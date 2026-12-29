// @vitest-environment node

/**
 * The stored provider insights against a real TimescaleDB: a chunk and its
 * coverage move together, a read the network no longer backs is removed, an
 * older read never overwrites a newer one, a claim taken over writes nothing,
 * a changed time zone or metric set restarts the claim, and account deletion
 * and retention drain what they own. Rolled-back transactions.
 * Skipped unless `DATABASE_URL` points at a database with the `AdvertisingInsight*` tables.
 */

import { and, eq } from "drizzle-orm"
import { describe, expect, test } from "vitest"
import { db } from "../../src/client"
import { ADVERTISING_INSIGHT_METRIC_SET_VERSION } from "../../src/partials"
import {
  advertisingInsightRepository,
  advertisingInventoryRepository,
  advertisingSyncRepository,
  clampCoverageToRetention,
  type InsightBucketRow,
  type InsightMetrics,
  unionCoverage,
} from "../../src/repositories/advertising-inventory"
// biome-ignore lint/performance/noNamespaceImport: the seeds read several tables
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

type Tx = Parameters<Parameters<typeof withRolledBackTransaction>[1]>[0]

const DAY_MS = 86_400_000
const DAY_ONE = new Date("2026-12-01T00:00:00Z")
const dayStart = (offsetDays: number) =>
  new Date(DAY_ONE.getTime() + offsetDays * DAY_MS)
const localDate = (offsetDays: number) =>
  dayStart(offsetDays).toISOString().slice(0, 10)
const READ_AT = new Date("2026-12-10T10:00:00Z")
const later = (minutes: number) =>
  new Date(READ_AT.getTime() + minutes * 60_000)

const noMetrics: InsightMetrics = {
  spend: null,
  impressions: null,
  clicksAll: null,
  linkClicks: null,
  messagingConversationsStarted: null,
  newMessagingConversations: null,
  leads: null,
  purchases: null,
  purchaseValue: null,
  comments: null,
  conversions: null,
  conversionsValue: null,
  allConversions: null,
  tiktokDirectMessageConversations: null,
  tiktokMessagingAppConversations: null,
  reach: null,
  frequency: null,
}

const dailyRow = (
  entityKey: string,
  offsetDays: number,
  metrics: Partial<InsightMetrics> = {},
): InsightBucketRow => ({
  entityKey,
  bucketStart: dayStart(offsetDays),
  localDate: localDate(offsetDays),
  localHour: null,
  metrics: { ...noMetrics, spend: "1.500000000", impressions: 10, ...metrics },
})

describe.skipIf(!realDatabaseUrl())("advertising insight repository", () => {
  const run = (
    fn: (input: {
      tx: Tx
      workspaceId: string
      accountId: string
      claim: (kind?: "insightsDaily" | "insightsHourly") => Promise<{
        workspaceId: string
        advertisingAccountId: string
        kind: "insightsDaily" | "insightsHourly"
        claimToken: string
        generation: number
        now: Date
      }>
    }) => Promise<void>,
  ) =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-insight",
        suffix: String(Date.now()),
      })
      const [stored] = await advertisingInventoryRepository.upsertSeenAccounts(
        {
          credentialId: "cred-1",
          workspaceId,
          network: "meta",
          generation: 1,
          now: READ_AT,
          accounts: [
            {
              accountKey: "act_1",
              name: "Shop",
              currency: "USD",
              timezone: "UTC",
              status: "active",
              providerStatus: "1",
              lifecycle: "active",
            },
          ],
        },
        tx,
      )
      const accountId = stored?.id as string
      const claim = async (
        kind: "insightsDaily" | "insightsHourly" = "insightsDaily",
      ) => {
        await advertisingInventoryRepository.ensureSyncStates(
          {
            workspaceId,
            kind,
            states: [
              {
                advertisingAccountId: accountId,
                cadenceMinutes: 60,
                nextSyncAt: READ_AT,
              },
            ],
          },
          tx,
        )
        const queued = (
          await advertisingSyncRepository.queueDue(
            {
              batchSize: 100,
              now: later(1),
              queuedUntil: later(11),
              stalledBefore: later(-15),
            },
            tx,
          )
        ).find(
          (pass) =>
            pass.advertisingAccountId === accountId && pass.kind === kind,
        )
        const claimToken = crypto.randomUUID()
        const claimed = await advertisingSyncRepository.claimRun(
          {
            advertisingAccountId: accountId,
            kind,
            queueToken: queued?.queueToken as string,
            claimToken,
            now: later(2),
          },
          tx,
        )
        return {
          workspaceId,
          advertisingAccountId: accountId,
          kind,
          claimToken,
          generation: claimed?.generation as number,
          now: later(2),
        }
      }
      await fn({ tx, workspaceId, accountId, claim })
    })

  const chunkOf = (
    pass: Awaited<
      ReturnType<Parameters<Parameters<typeof run>[0]>[0]["claim"]>
    >,
    overrides: {
      from: number
      to: number
      rows: InsightBucketRow[]
      dataAsOf?: Date
      accountTimezone?: string
      correctionCursorAt?: Date | null
      completesCorrection?: boolean
    },
  ) => ({
    ...pass,
    network: "meta" as const,
    grain: "daily" as const,
    entityLevel: "ad" as const,
    accountTimezone: overrides.accountTimezone ?? "UTC",
    currency: "USD",
    windowStartUtc: dayStart(overrides.from),
    windowEndUtc: dayStart(overrides.to + 1),
    claimed: {
      from: dayStart(overrides.from),
      to: dayStart(overrides.to + 1),
    },
    dataAsOf: overrides.dataAsOf ?? READ_AT,
    rows: overrides.rows,
    correctionCursorAt: overrides.correctionCursorAt ?? null,
    completesCorrection: overrides.completesCorrection ?? false,
  })

  const storedRows = (tx: Tx, accountId: string) =>
    tx
      .select({
        entityKey: schema.advertisingInsightDailyModel.entityKey,
        bucketStart: schema.advertisingInsightDailyModel.bucketStart,
        spend: schema.advertisingInsightDailyModel.spend,
        impressions: schema.advertisingInsightDailyModel.impressions,
        dataAsOf: schema.advertisingInsightDailyModel.dataAsOf,
      })
      .from(schema.advertisingInsightDailyModel)
      .where(
        eq(schema.advertisingInsightDailyModel.advertisingAccountId, accountId),
      )
      .orderBy(
        schema.advertisingInsightDailyModel.entityKey,
        schema.advertisingInsightDailyModel.bucketStart,
      )

  const coverageOf = (tx: Tx, accountId: string) =>
    advertisingInsightRepository.findCoverage(
      { advertisingAccountId: accountId, grain: "daily", entityLevel: "ad" },
      tx,
    )

  test("a chunk stores its rows and the claim together, exact decimals and NULL kept", () =>
    run(async ({ tx, accountId, claim }) => {
      const pass = await claim()
      const result = await advertisingInsightRepository.commitChunk(
        chunkOf(pass, {
          from: 0,
          to: 1,
          rows: [
            dailyRow("ad-1", 0, { spend: "0.000000123", purchases: null }),
            dailyRow("ad-1", 1, { spend: "0.000000000", impressions: 0 }),
          ],
        }),
        tx,
      )
      expect(result).toEqual({ applied: true, written: 2, removed: 0 })
      const rows = await storedRows(tx, accountId)
      expect(rows.map((row) => row.spend)).toEqual([
        "0.000000123",
        "0.000000000",
      ])
      expect(rows[1]?.impressions).toBe(0)
      const [raw] = await tx
        .select({ purchases: schema.advertisingInsightDailyModel.purchases })
        .from(schema.advertisingInsightDailyModel)
        .where(eq(schema.advertisingInsightDailyModel.entityKey, "ad-1"))
        .limit(1)
      expect(raw?.purchases).toBeNull()
      expect(await coverageOf(tx, accountId)).toMatchObject({
        coveredFromAt: dayStart(0),
        coveredToAt: dayStart(2),
      })
    }))

  test("a newer read replaces the window: an ad the network no longer returns is removed, a returned one is updated", () =>
    run(async ({ tx, accountId, claim }) => {
      const pass = await claim()
      await advertisingInsightRepository.commitChunk(
        chunkOf(pass, {
          from: 0,
          to: 0,
          rows: [dailyRow("ad-1", 0), dailyRow("ad-gone", 0)],
        }),
        tx,
      )
      const result = await advertisingInsightRepository.commitChunk(
        chunkOf(pass, {
          from: 0,
          to: 0,
          dataAsOf: later(30),
          rows: [dailyRow("ad-1", 0, { spend: "9.000000000" })],
        }),
        tx,
      )
      expect(result).toMatchObject({ applied: true, removed: 1 })
      const rows = await storedRows(tx, accountId)
      expect(rows.map((row) => [row.entityKey, row.spend])).toEqual([
        ["ad-1", "9.000000000"],
      ])
    }))

  test("a read that returns the same numbers writes nothing and still keeps the rows (no WAL for what did not move)", () =>
    run(async ({ tx, accountId, claim }) => {
      const pass = await claim()
      const rows = [dailyRow("ad-1", 0), dailyRow("ad-2", 0)]
      await advertisingInsightRepository.commitChunk(
        chunkOf(pass, { from: 0, to: 0, rows }),
        tx,
      )
      const again = await advertisingInsightRepository.commitChunk(
        chunkOf(pass, { from: 0, to: 0, dataAsOf: later(30), rows }),
        tx,
      )
      expect(again).toEqual({ applied: true, written: 0, removed: 0 })
      const changed = await advertisingInsightRepository.commitChunk(
        chunkOf(pass, {
          from: 0,
          to: 0,
          dataAsOf: later(60),
          rows: [
            dailyRow("ad-1", 0, { impressions: 11 }),
            rows[1] as InsightBucketRow,
          ],
        }),
        tx,
      )
      expect(changed).toEqual({ applied: true, written: 1, removed: 0 })
      expect(await storedRows(tx, accountId)).toHaveLength(2)
      // The claim's freshness still moves: the pass did read the network.
      expect((await coverageOf(tx, accountId))?.dataAsOf).toEqual(later(60))
    }))

  test("an older read never overwrites or removes what a newer read stored", () =>
    run(async ({ tx, accountId, claim }) => {
      const pass = await claim()
      await advertisingInsightRepository.commitChunk(
        chunkOf(pass, {
          from: 0,
          to: 0,
          dataAsOf: later(30),
          rows: [dailyRow("ad-1", 0, { spend: "9.000000000" })],
        }),
        tx,
      )
      await advertisingInsightRepository.commitChunk(
        chunkOf(pass, {
          from: 0,
          to: 0,
          dataAsOf: READ_AT,
          rows: [dailyRow("ad-1", 0, { spend: "1.000000000" })],
        }),
        tx,
      )
      const rows = await storedRows(tx, accountId)
      expect(rows.map((row) => row.spend)).toEqual(["9.000000000"])
      expect((await coverageOf(tx, accountId))?.dataAsOf).toEqual(later(30))
    }))

  test("a worker that lost its claim writes nothing, not even coverage", () =>
    run(async ({ tx, accountId, claim }) => {
      const pass = await claim()
      const result = await advertisingInsightRepository.commitChunk(
        chunkOf(
          { ...pass, claimToken: "someone-else", generation: pass.generation },
          { from: 0, to: 0, rows: [dailyRow("ad-1", 0)] },
        ),
        tx,
      )
      expect(result).toEqual({ applied: false })
      expect(await storedRows(tx, accountId)).toHaveLength(0)
      expect(await coverageOf(tx, accountId)).toBeNull()
    }))

  test("adjacent chunks join the claim; a disjoint older chunk is stored but not claimed", () =>
    run(async ({ tx, accountId, claim }) => {
      const pass = await claim()
      await advertisingInsightRepository.commitChunk(
        chunkOf(pass, { from: 10, to: 12, rows: [dailyRow("ad-1", 10)] }),
        tx,
      )
      await advertisingInsightRepository.commitChunk(
        chunkOf(pass, { from: 7, to: 9, rows: [dailyRow("ad-1", 7)] }),
        tx,
      )
      expect(await coverageOf(tx, accountId)).toMatchObject({
        coveredFromAt: dayStart(7),
        coveredToAt: dayStart(13),
      })
      await advertisingInsightRepository.commitChunk(
        chunkOf(pass, { from: 0, to: 2, rows: [dailyRow("ad-1", 0)] }),
        tx,
      )
      expect(await coverageOf(tx, accountId)).toMatchObject({
        coveredFromAt: dayStart(7),
        coveredToAt: dayStart(13),
      })
      expect(await storedRows(tx, accountId)).toHaveLength(3)
    }))

  test("a changed account time zone restarts the claim", () =>
    run(async ({ tx, accountId, claim }) => {
      const pass = await claim()
      await advertisingInsightRepository.commitChunk(
        chunkOf(pass, { from: 0, to: 5, rows: [dailyRow("ad-1", 0)] }),
        tx,
      )
      await advertisingInsightRepository.commitChunk(
        chunkOf(pass, {
          from: 20,
          to: 21,
          accountTimezone: "Asia/Ho_Chi_Minh",
          rows: [dailyRow("ad-1", 20)],
        }),
        tx,
      )
      expect(await coverageOf(tx, accountId)).toMatchObject({
        accountTimezone: "Asia/Ho_Chi_Minh",
        coveredFromAt: dayStart(20),
      })
    }))

  test("the first commit of a metric set drops the claim of another set over the same rows", () =>
    run(async ({ tx, workspaceId, accountId, claim }) => {
      const pass = await claim()
      await tx.insert(schema.advertisingInsightCoverageModel).values({
        workspaceId,
        advertisingAccountId: accountId,
        grain: "daily",
        entityLevel: "ad",
        metricSetVersion: ADVERTISING_INSIGHT_METRIC_SET_VERSION + 1,
        accountTimezone: "UTC",
        coveredFromAt: dayStart(0),
        coveredToAt: dayStart(9),
        dataAsOf: READ_AT,
      })
      await advertisingInsightRepository.commitChunk(
        chunkOf(pass, { from: 0, to: 0, rows: [dailyRow("ad-1", 0)] }),
        tx,
      )
      const versions = await tx
        .select({
          version: schema.advertisingInsightCoverageModel.metricSetVersion,
        })
        .from(schema.advertisingInsightCoverageModel)
        .where(
          eq(
            schema.advertisingInsightCoverageModel.advertisingAccountId,
            accountId,
          ),
        )
      expect(versions.map((row) => row.version)).toEqual([
        ADVERTISING_INSIGHT_METRIC_SET_VERSION,
      ])
    }))

  test("an hourly chunk read before its first hour closed claims nothing", () =>
    run(async ({ tx, accountId, claim }) => {
      const pass = await claim("insightsHourly")
      const result = await advertisingInsightRepository.commitChunk(
        {
          ...pass,
          network: "meta",
          grain: "hourly",
          entityLevel: "ad",
          accountTimezone: "UTC",
          currency: "USD",
          windowStartUtc: dayStart(0),
          windowEndUtc: dayStart(1),
          claimed: { from: dayStart(0), to: dayStart(0) },
          dataAsOf: READ_AT,
          rows: [
            {
              entityKey: "ad-1",
              bucketStart: dayStart(0),
              localDate: localDate(0),
              localHour: 0,
              metrics: { ...noMetrics, impressions: 5 },
            },
          ],
          correctionCursorAt: null,
          completesCorrection: false,
        },
        tx,
      )
      expect(result).toMatchObject({ applied: true, written: 1 })
      expect(
        await advertisingInsightRepository.findCoverage(
          {
            advertisingAccountId: accountId,
            grain: "hourly",
            entityLevel: "ad",
          },
          tx,
        ),
      ).toBeNull()
    }))

  test("queueing an insights pass leaves the manual inventory jobs waiting for their own pass", () =>
    run(async ({ tx, workspaceId, accountId, claim }) => {
      await advertisingInventoryRepository.ensureSyncStates(
        {
          workspaceId,
          states: [
            {
              advertisingAccountId: accountId,
              cadenceMinutes: 1440,
              nextSyncAt: later(24 * 60 * 30),
            },
          ],
        },
        tx,
      )
      const requested = await advertisingSyncRepository.requestPass(
        {
          workspaceId,
          advertisingAccountId: accountId,
          requestedBy: "t1",
          now: later(0),
          cooldownMs: 5 * 60_000,
          queueExpiresAt: later(10),
        },
        tx,
      )
      expect(requested.kind).toBe("queued")
      await claim("insightsDaily")
      const [job] = await tx
        .select({ queueToken: schema.advertisingSyncJobModel.queueToken })
        .from(schema.advertisingSyncJobModel)
        .where(
          eq(schema.advertisingSyncJobModel.advertisingAccountId, accountId),
        )
      expect(job?.queueToken).toBe(
        requested.kind === "queued" ? requested.queueToken : null,
      )
    }))

  test("a correction cursor only moves toward older days and a finished correction clears it and stamps its time", () =>
    run(async ({ tx, accountId, claim }) => {
      const pass = await claim()
      const commit = (overrides: Parameters<typeof chunkOf>[1]) =>
        advertisingInsightRepository.commitChunk(chunkOf(pass, overrides), tx)
      await commit({
        from: 8,
        to: 9,
        rows: [],
        correctionCursorAt: dayStart(8),
      })
      await commit({
        from: 4,
        to: 7,
        rows: [],
        correctionCursorAt: dayStart(4),
      })
      await commit({
        from: 6,
        to: 7,
        rows: [],
        correctionCursorAt: dayStart(6),
      })
      expect(await coverageOf(tx, accountId)).toMatchObject({
        correctionCursorAt: dayStart(4),
        lastCorrectionAt: null,
      })
      await commit({
        from: 0,
        to: 3,
        rows: [],
        correctionCursorAt: dayStart(0),
        completesCorrection: true,
        dataAsOf: later(5),
      })
      expect(await coverageOf(tx, accountId)).toMatchObject({
        correctionCursorAt: null,
        lastCorrectionAt: later(5),
      })
    }))

  test("a correction pass older than a day is not resumed: the next chunk starts a new pass instead of keeping the stale cursor", () =>
    run(async ({ tx, accountId, claim }) => {
      const pass = await claim()
      const commit = (overrides: Parameters<typeof chunkOf>[1]) =>
        advertisingInsightRepository.commitChunk(chunkOf(pass, overrides), tx)
      await commit({
        from: 4,
        to: 7,
        rows: [],
        correctionCursorAt: dayStart(4),
      })
      await commit({
        from: 8,
        to: 9,
        rows: [],
        correctionCursorAt: dayStart(8),
        dataAsOf: new Date(READ_AT.getTime() + 25 * 60 * 60 * 1000),
      })
      expect(await coverageOf(tx, accountId)).toMatchObject({
        correctionCursorAt: dayStart(8),
      })
    }))

  test("deleting an account through the production slice also drains its stored insight rows and its claim", () =>
    run(async ({ tx, workspaceId, accountId, claim }) => {
      const pass = await claim()
      await advertisingInsightRepository.commitChunk(
        chunkOf(pass, {
          from: 0,
          to: 40,
          rows: [dailyRow("ad-1", 0), dailyRow("ad-1", 30)],
        }),
        tx,
      )
      // The network proved the account gone before the retention cutoff (the state the deletion job selects).
      const deletedAt = new Date("2026-12-01T10:00:00Z")
      await tx
        .update(schema.advertisingAccountModel)
        .set({ lifecycle: "deleted", tombstonedAt: deletedAt })
        .where(eq(schema.advertisingAccountModel.id, accountId))
      let gone = false
      for (let slice = 0; slice < 10 && !gone; slice += 1) {
        gone = (
          await advertisingSyncRepository.deleteAccountSlice(
            {
              workspaceId,
              advertisingAccountId: accountId,
              limit: 100,
              now: deletedAt,
              tombstonedBefore: new Date(deletedAt.getTime() + 1),
              isAttentionEnabled: true,
            },
            tx,
          )
        ).gone
      }
      expect(gone).toBe(true)
      expect(await storedRows(tx, accountId)).toHaveLength(0)
      expect(await coverageOf(tx, accountId)).toBeNull()
    }))

  test("account deletion drains the stored rows in slices and reports when none are left", () =>
    run(async ({ tx, workspaceId, accountId, claim }) => {
      const pass = await claim()
      await advertisingInsightRepository.commitChunk(
        chunkOf(pass, {
          from: 0,
          to: 40,
          rows: [
            dailyRow("ad-1", 0),
            dailyRow("ad-1", 20),
            dailyRow("ad-1", 40),
          ],
        }),
        tx,
      )
      const scope = { workspaceId, advertisingAccountId: accountId }
      expect(await advertisingInsightRepository.hasAccountRows(scope, tx)).toBe(
        true,
      )
      let deleted = 0
      for (let slice = 0; slice < 5; slice += 1) {
        deleted += await advertisingInsightRepository.deleteAccountSlice(
          { ...scope, sliceDays: 14 },
          tx,
        )
      }
      expect(deleted).toBe(3)
      expect(await advertisingInsightRepository.hasAccountRows(scope, tx)).toBe(
        false,
      )
    }))

  test("retention clipping cuts a claim to the floor and removes one that ended before it", () =>
    run(async ({ tx, accountId, claim }) => {
      const pass = await claim()
      await advertisingInsightRepository.commitChunk(
        chunkOf(pass, { from: 0, to: 9, rows: [dailyRow("ad-1", 0)] }),
        tx,
      )
      await advertisingInsightRepository.clipCoverage(
        { grain: "daily", floor: dayStart(4), limit: 10 },
        tx,
      )
      expect(await coverageOf(tx, accountId)).toMatchObject({
        coveredFromAt: dayStart(4),
      })
      await advertisingInsightRepository.clipCoverage(
        { grain: "daily", floor: dayStart(20), limit: 10 },
        tx,
      )
      expect(await coverageOf(tx, accountId)).toBeNull()
    }))

  test("daily chunk keys stay unique per entity and bucket: the same read twice stores one row", () =>
    run(async ({ tx, workspaceId, accountId, claim }) => {
      const pass = await claim()
      const input = chunkOf(pass, {
        from: 0,
        to: 0,
        rows: [dailyRow("ad-1", 0)],
      })
      await advertisingInsightRepository.commitChunk(input, tx)
      await advertisingInsightRepository.commitChunk(input, tx)
      const count = await tx
        .select({ key: schema.advertisingInsightDailyModel.entityKey })
        .from(schema.advertisingInsightDailyModel)
        .where(
          and(
            eq(schema.advertisingInsightDailyModel.workspaceId, workspaceId),
            eq(
              schema.advertisingInsightDailyModel.advertisingAccountId,
              accountId,
            ),
          ),
        )
      expect(count).toHaveLength(1)
    }))
})

describe("coverage intervals", () => {
  const interval = (from: number, to: number) => ({
    from: dayStart(from),
    to: dayStart(to),
  })

  test("touching intervals join, a disjoint newer one replaces, a disjoint older one is ignored", () => {
    expect(unionCoverage(interval(2, 4), interval(4, 6))).toEqual(
      interval(2, 6),
    )
    expect(unionCoverage(interval(2, 4), interval(8, 9))).toEqual(
      interval(8, 9),
    )
    expect(unionCoverage(interval(8, 9), interval(2, 4))).toEqual(
      interval(8, 9),
    )
    expect(unionCoverage(null, interval(1, 2))).toEqual(interval(1, 2))
  })

  test("a claim is cut to the live retention floor and vanishes when it ended before it", () => {
    expect(clampCoverageToRetention(interval(2, 9), dayStart(5))).toEqual(
      interval(5, 9),
    )
    expect(clampCoverageToRetention(interval(2, 4), dayStart(5))).toBeNull()
  })
})
