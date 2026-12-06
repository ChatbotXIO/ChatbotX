// @vitest-environment node

/**
 * The per-rule figures of the Auto send list against a real database: the rule
 * dimension of `ConversionDailyStat` (rollup, fold, reads), today's live part,
 * the bounded reason / last-send reads and their plans, and the keyed name read.
 * Every test runs in a transaction that is rolled back. Opt-in: skipped unless
 * `DATABASE_URL` points at a reachable database with the conversions migrations
 * (including the `ruleId` column of `ConversionDailyStat`) applied.
 */

import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { type DatabaseClient, eq, sql } from "../../src/client"
import { relations } from "../../src/relations"
import {
  conversionEventRepository,
  ruleLastSentQuery,
  ruleSkipReasonsQuery,
} from "../../src/repositories/conversion-event/repository"
import { conversionStatRepository } from "../../src/repositories/conversion-stat/repository"
import { userRepository } from "../../src/repositories/user/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const DAY = "2026-12-02"
const T0 = new Date("2026-12-02T10:00:00.000Z")
const SINCE = new Date("2026-11-01T00:00:00.000Z")
const NO_RULE = "0"
// Chunk indexes carry the parent name truncated to 63 bytes:
// "_hyper_N_M_chunk_ConversionEvent_workspaceId_ruleId_occurre".
const RULE_INDEX_PREFIX = "ConversionEvent_workspaceId_ruleId_occurre"

type PlanNode = {
  "Node Type"?: string
  "Index Name"?: string
  "Actual Loops"?: number
  Plans?: PlanNode[]
}

const nodesOf = (node: PlanNode): PlanNode[] => [
  node,
  ...(node.Plans ?? []).flatMap(nodesOf),
]

describe.skipIf(!databaseUrl)("conversion rule stats repositories", () => {
  let client: Client
  let db: DatabaseClient
  let counter = 0

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl ?? undefined })
    await client.connect()
    db = drizzle({ client, relations })
  })

  afterAll(async () => {
    await client.end()
  })

  const seedWorkspace = async (tx: DatabaseClient) => {
    const suffix = `${Date.now()}-${Math.random()}`
    const { workspaceId, ownerId } = await seedOwnerWorkspace(tx, {
      prefix: "rule-stats",
      suffix,
      ownerName: "Lan Owner",
    })
    return { workspaceId, ownerId }
  }

  const event = async (
    tx: DatabaseClient,
    workspaceId: string,
    overrides: Partial<typeof schema.conversionEventModel.$inferInsert> = {},
  ) => {
    counter += 1
    const id = `mc_rule_${counter}_${Math.floor(Math.random() * 1e9)}`
    await conversionEventRepository.recordTerminal(
      {
        id,
        occurredAt: T0,
        workspaceId,
        originStore: "metaCapi",
        originId: id,
        platform: "meta",
        destinationKey: "meta:messenger:1",
        channel: "messenger",
        event: "purchase",
        providerEventName: "Purchase",
        source: "autoSend",
        rawSource: "adsConversion",
        status: "sent",
        currency: "USD",
        value: "10",
        recordedAt: T0,
        ...overrides,
      },
      tx,
    )
  }

  const recompute = (tx: DatabaseClient, workspaceId: string) =>
    conversionStatRepository.recomputeDay(
      { workspaceId, localDate: DAY, timezone: "UTC" },
      tx,
    )

  test("the rollup keeps one row per rule, and the totals without the rule are unchanged", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      await event(tx, workspaceId, { ruleId: "11" })
      await event(tx, workspaceId, { ruleId: "11" })
      await event(tx, workspaceId, { ruleId: "12" })
      await event(tx, workspaceId, { source: "flow" })
      await recompute(tx, workspaceId)

      const rows = await tx
        .select()
        .from(schema.conversionDailyStatModel)
        .where(eq(schema.conversionDailyStatModel.workspaceId, workspaceId))
      expect(
        rows.map((row) => [row.ruleId, row.source, Number(row.count)]).sort(),
      ).toEqual([
        [NO_RULE, "flow", 1],
        ["11", "autoSend", 2],
        ["12", "autoSend", 1],
      ])
      const totals = await conversionStatRepository.aggregateRange(
        { workspaceId, since: DAY, until: DAY },
        tx,
      )
      expect(
        totals.reduce((sum, row) => sum + row.count, 0),
        "summing over rules gives the same totals as before the dimension",
      ).toBe(4)
      expect(totals.find((row) => row.source === "autoSend")?.count).toBe(3)
    })
  })

  test("a rerun of the rollup replaces the day, and an event of no rule never collides with a rule", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      await event(tx, workspaceId, { ruleId: "11" })
      await event(tx, workspaceId, { ruleId: null })
      await recompute(tx, workspaceId)
      await recompute(tx, workspaceId)

      const rows = await tx
        .select()
        .from(schema.conversionDailyStatModel)
        .where(eq(schema.conversionDailyStatModel.workspaceId, workspaceId))
      expect(rows).toHaveLength(2)
    })
  })

  test("aggregateByRule sums the days of the asked rules only, skips test sends and events of no rule", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      await event(tx, workspaceId, { ruleId: "11" })
      await event(tx, workspaceId, { ruleId: "11", status: "skipped" })
      await event(tx, workspaceId, { ruleId: "12" })
      await event(tx, workspaceId, { ruleId: "11", isTest: true })
      await event(tx, workspaceId, { ruleId: null })
      await recompute(tx, workspaceId)

      const stats = await conversionStatRepository.aggregateByRule(
        { workspaceId, since: DAY, until: DAY, ruleIds: ["11"] },
        tx,
      )
      expect(
        stats
          .map(({ ruleId, status, count }) => [ruleId, status, count])
          .sort(),
      ).toEqual([
        ["11", "sent", 1],
        ["11", "skipped", 1],
      ])
      expect(
        await conversionStatRepository.aggregateByRule(
          { workspaceId, since: DAY, until: DAY, ruleIds: [] },
          tx,
        ),
      ).toEqual([])
      expect(
        await conversionStatRepository.aggregateByRule(
          { workspaceId, since: DAY, until: DAY, ruleIds: [NO_RULE] },
          tx,
        ),
        "the rows of no rule are only readable by asking for rule 0 on purpose",
      ).toHaveLength(1)
    })
  })

  test("foldMonth keeps the rule dimension and a rerun changes nothing", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      for (const [localDate, ruleId] of [
        ["2024-03-01", "11"],
        ["2024-03-15", "11"],
        ["2024-03-15", NO_RULE],
      ] as const) {
        await tx.insert(schema.conversionDailyStatModel).values({
          workspaceId,
          period: "day",
          localDate,
          destinationKey: "meta:messenger:1",
          platform: "meta",
          event: "purchase",
          source: "autoSend",
          status: "sent",
          currency: "USD",
          ruleId,
          count: 2,
          valueSum: "5",
        })
      }
      const key = { workspaceId, month: "2024-03-01" }
      await conversionStatRepository.foldMonth(key, tx)
      await conversionStatRepository.foldMonth(key, tx)

      const rows = await tx
        .select()
        .from(schema.conversionDailyStatModel)
        .where(eq(schema.conversionDailyStatModel.workspaceId, workspaceId))
      expect(
        rows.map((row) => [row.period, row.ruleId, Number(row.count)]).sort(),
      ).toEqual([
        ["month", NO_RULE, 2],
        ["month", "11", 4],
      ])
    })
  })

  test("today's part counts the raw rows of the asked rules by outcome, without test sends", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      await event(tx, workspaceId, { ruleId: "11" })
      await event(tx, workspaceId, { ruleId: "11", status: "failed" })
      await event(tx, workspaceId, { ruleId: "11", isTest: true })
      await event(tx, workspaceId, { ruleId: "12" })

      const live = await conversionEventRepository.aggregateLiveByRule(
        {
          workspaceId,
          since: new Date("2026-12-02T00:00:00.000Z"),
          until: new Date("2026-12-02T23:59:59.999Z"),
          ruleIds: ["11"],
        },
        tx,
      )
      expect(
        live.map(({ ruleId, status, count }) => [ruleId, status, count]).sort(),
      ).toEqual([
        ["11", "failed", 1],
        ["11", "sent", 1],
      ])
    })
  })

  test("the reason and the last send are read per rule, newest first and capped", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const later = new Date("2026-12-03T08:00:00.000Z")
      await event(tx, workspaceId, {
        ruleId: "11",
        status: "skipped",
        statusReason: "skipped_no_identity",
      })
      await event(tx, workspaceId, {
        ruleId: "11",
        status: "skipped",
        statusReason: "skipped_no_identity",
      })
      await event(tx, workspaceId, {
        ruleId: "11",
        status: "skipped",
        statusReason: "skipped_region",
      })
      await event(tx, workspaceId, {
        ruleId: "11",
        occurredAt: later,
        sentAt: later,
      })
      await event(tx, workspaceId, { ruleId: "12", status: "skipped" })
      // No `sentAt`: the delivery time is the first terminal write, never the time the event happened.
      await event(tx, workspaceId, { ruleId: "13", recordedAt: later })

      const details = await conversionEventRepository.summarizeRuleDetails(
        {
          workspaceId,
          since: SINCE,
          skippedRuleIds: ["11"],
          sentRuleIds: ["11", "13"],
        },
        tx,
      )
      expect(
        details.skipReasons
          .map(({ statusReason, count }) => [statusReason, count])
          .sort(),
      ).toEqual([
        ["skipped_no_identity", 2],
        ["skipped_region", 1],
      ])
      expect(
        details.lastSent.sort((a, b) => a.ruleId.localeCompare(b.ruleId)),
      ).toEqual([
        { ruleId: "11", sentAt: later },
        { ruleId: "13", sentAt: later },
      ])
      expect(
        await conversionEventRepository.summarizeRuleDetails(
          { workspaceId, since: SINCE, skippedRuleIds: [], sentRuleIds: [] },
          tx,
        ),
      ).toEqual({ skipReasons: [], lastSent: [] })
    })
  })

  test("a rule's last send is the newest delivery even when an older event was delivered later", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      // A happened yesterday and was delivered today; B happened today and was delivered earlier today.
      const deliveredLate = new Date("2026-12-03T20:00:00.000Z")
      await event(tx, workspaceId, {
        ruleId: "11",
        occurredAt: new Date("2026-12-02T10:00:00.000Z"),
        sentAt: deliveredLate,
      })
      await event(tx, workspaceId, {
        ruleId: "11",
        occurredAt: new Date("2026-12-03T09:00:00.000Z"),
        sentAt: new Date("2026-12-03T09:01:00.000Z"),
      })

      const details = await conversionEventRepository.summarizeRuleDetails(
        { workspaceId, since: SINCE, skippedRuleIds: [], sentRuleIds: ["11"] },
        tx,
      )

      expect(details.lastSent).toEqual([
        { ruleId: "11", sentAt: deliveredLate },
      ])
    })
  })

  test("both detail reads probe the workspace-and-rule index per rule, never the table", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      for (let index = 0; index < 30; index++) {
        await event(tx, workspaceId, {
          ruleId: String(11 + (index % 3)),
          status: index % 2 === 0 ? "skipped" : "sent",
        })
      }
      await tx.execute(sql`ANALYZE "ConversionEvent"`)
      await tx.execute(sql`SET LOCAL enable_seqscan = off`)
      const input = {
        workspaceId,
        since: SINCE,
        skippedRuleIds: ["11", "12", "13"],
        sentRuleIds: ["11", "12", "13"],
      }

      for (const query of [
        ruleSkipReasonsQuery(input),
        ruleLastSentQuery(input),
      ]) {
        const plan = await tx.execute<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
          sql`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`,
        )
        const nodes = nodesOf(plan.rows[0]?.["QUERY PLAN"][0]?.Plan ?? {})
        expect(
          nodes.some((node) => node["Index Name"]?.includes(RULE_INDEX_PREFIX)),
          "reads through the workspace-and-rule index",
        ).toBe(true)
        expect(
          // Chunks seeded by other tests may plan a Seq Scan the executor never reaches; none may run.
          nodes.some(
            (node) =>
              node["Node Type"] === "Seq Scan" &&
              (node["Actual Loops"] ?? 0) > 0,
          ),
          "no sequential scan of the history",
        ).toBe(false)
      }
    })
  })

  test("the names of the editors are read in one keyed read, and a user that is gone is absent", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { ownerId } = await seedWorkspace(tx)

      expect(
        await userRepository.listNames([ownerId, "9999999999"], tx),
      ).toEqual([{ id: ownerId, name: "Lan Owner" }])
      expect(await userRepository.listNames([], tx)).toEqual([])
    })
  })
})
