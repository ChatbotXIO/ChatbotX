// @vitest-environment node

/**
 * The Conversions destination inventory against a real database: the SQL
 * classification, the ad-customer aggregate, keyset paging and the plans.
 * Every test runs in a transaction that is rolled back. Opt-in: skipped unless
 * `DATABASE_URL` points at a reachable database that has the conversions
 * migrations applied (`pnpm --filter @chatbotx.io/database test:db`).
 */

import { drizzle } from "drizzle-orm/node-postgres"
import { PgDialect } from "drizzle-orm/pg-core"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { type DatabaseClient, type SQL, sql } from "../../src/client"
import { relations } from "../../src/relations"
import {
  type ConversionDestinationFactsInput,
  type ConversionDestinationRow,
  compareConversionDestinationPositions,
  conversionDestinationRankedSql,
  conversionDestinationRepository,
} from "../../src/repositories/conversion-destination/repository"
import { conversionStatRepository } from "../../src/repositories/conversion-stat/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const SEQ_SCAN_ON_REFERRALS = /Seq Scan on "?ContactReferralEvent/

const EVENTS_PER_DESTINATION = 600
/** Skipped events seeded for the hot destination, across two workspaces. */
const SEEDED_HOT_EVENTS = 6000
/** Rows the lifetime-counts page reads: 3 destinations x 200 days x 2 statuses. */
const LIFETIME_PAGE_ROWS = 1200
/** Rolled-up rows seeded for 5 other destinations: 30 days x 5 sources each. */
const SEEDED_OTHER_STAT_ROWS = 750

type SeqScanNode = {
  "Node Type"?: string
  "Actual Rows"?: number
  "Actual Loops"?: number
  "Rows Removed by Filter"?: number
  Plans?: SeqScanNode[]
}

/** Rows every Seq Scan node of a plan read (returned plus filtered out), over all its loops. */
const seqScanRowsExamined = (node: SeqScanNode): number =>
  (node["Node Type"] === "Seq Scan"
    ? ((node["Actual Rows"] ?? 0) + (node["Rows Removed by Filter"] ?? 0)) *
      (node["Actual Loops"] ?? 1)
    : 0) +
  (node.Plans ?? []).reduce((sum, child) => sum + seqScanRowsExamined(child), 0)

/** The plan tree of a query (EXPLAIN ANALYZE, JSON), for structural assertions. */
const explainPlanNode = async (
  tx: DatabaseClient,
  query: SQL,
): Promise<SeqScanNode> => {
  const plan = await tx.execute<{ "QUERY PLAN": { Plan: SeqScanNode }[] }>(
    sql`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`,
  )
  return plan.rows[0]?.["QUERY PLAN"][0]?.Plan ?? {}
}

const DESTINATION_INDEX = /ConversionEvent_workspaceId_dest/
const INDEX_SCAN_ROWS_ALL =
  /Index (?:Only )?Scan[^\n]*actual time=[^\n]*rows=(\d+)/g
const SORT_INPUT_ROWS = /Sort[^\n]*actual time=[^\n]*rows=(\d+)/g
const STATUS_INDEX_ONLY_SCAN =
  /Index (?:Only )?Scan using "[^"]*ConversionEvent_workspaceId_destKey_status/g
const WORKING_TABLE_SCAN =
  /(?:Index|Index Only|Bitmap Heap|Seq) Scan[^\n]* on "MetaCapiEvent" m[^\n]*loops=(\d+)/g
const WORKSPACE_IN_INDEX_COND = /Index Cond: \(\("workspaceId" = /
const INDEX_SCAN_ROWS = /Index (?:Only )?Scan[^\n]*actual time=[^\n]*rows=(\d+)/

const NOW = new Date("2026-12-04T12:00:00.000Z")
const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY_MS)
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * HOUR_MS)

const factsInput = (
  workspaceId: string,
  overrides: Partial<ConversionDestinationFactsInput> = {},
): ConversionDestinationFactsInput => ({
  workspaceId,
  reportingSince: daysAgo(30),
  failureWindowSince: hoursAgo(24),
  maxDeliveryLagMs: 62 * DAY_MS,
  adCustomersSince7d: daysAgo(7),
  reportingSinceLocalDate: daysAgo(30).toISOString().slice(0, 10),
  metaSendingSources: ["flow", "trigger", "manual", "import", "offline"],
  eventSampleLimit: 500,
  highFailureMinAttempts: 20,
  highFailureRatio: 0.2,
  scopeRequiredByChannel: {
    messenger: true,
    instagram: true,
    whatsapp: false,
  },
  whatsappConfigured: true,
  ...overrides,
})

type Seeded = { inboxId: string; integrationId: string; key: string }
type MessengerOverrides = Partial<
  typeof schema.integrationMessengerModel.$inferInsert
>

const explainText = async (tx: DatabaseClient, query: SQL): Promise<string> => {
  const plan = await tx.execute<{ "QUERY PLAN": string }>(
    sql`EXPLAIN (ANALYZE, BUFFERS) ${query}`,
  )
  return plan.rows.map((row) => row["QUERY PLAN"]).join("\n")
}

describe.skipIf(!databaseUrl)("conversion destination repository", () => {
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
    const { workspaceId } = await seedOwnerWorkspace(tx, {
      prefix: "conversion-destination",
      suffix,
    })
    return workspaceId
  }

  const seedInbox = async (tx: DatabaseClient, workspaceId: string) => {
    counter += 1
    const [inbox] = await tx
      .insert(schema.inboxModel)
      .values({
        name: `inbox-${counter}`,
        channel: "webchat",
        sourceId: `conversion-destination-${Date.now()}-${counter}`,
        workspaceId,
      })
      .returning({ id: schema.inboxModel.id })
    return inbox.id
  }

  /** A messenger destination; connected unless `overrides` say otherwise. */
  const seedMessenger = async (
    tx: DatabaseClient,
    workspaceId: string,
    overrides: MessengerOverrides = {},
  ): Promise<Seeded> => {
    const inboxId = await seedInbox(tx, workspaceId)
    counter += 1
    const [integration] = await tx
      .insert(schema.integrationMessengerModel)
      .values({
        auth: {},
        conversationStarters: [],
        persistentMenus: [],
        personas: [],
        pageId: `page-${Date.now()}-${counter}`,
        name: `Page ${counter}`,
        workspaceId,
        inboxId,
        datasetId: "dataset-1",
        hasCapiScope: true,
        ...overrides,
      })
      .returning({ id: schema.integrationMessengerModel.id })
    return {
      inboxId,
      integrationId: integration.id,
      key: `meta:messenger:${inboxId}`,
    }
  }

  const seedEvent = async (
    tx: DatabaseClient,
    workspaceId: string,
    key: string,
    status: "sent" | "failed" | "skipped",
    occurredAt: Date,
    overrides: Partial<typeof schema.conversionEventModel.$inferInsert> = {},
  ) => {
    counter += 1
    await tx.insert(schema.conversionEventModel).values({
      id: `mc_${Date.now()}${counter}`,
      occurredAt,
      workspaceId,
      originStore: "adsConversion",
      originId: `${counter}`,
      platform: "meta",
      destinationKey: key,
      channel: "messenger",
      event: "purchase",
      providerEventName: "Purchase",
      source: "autoSend",
      rawSource: "rule",
      status,
      recordedAt: occurredAt,
      ...overrides,
    })
  }

  /** Other workspaces' in-flight and finished working rows, over several integrations, then ANALYZE. */
  const seedOtherWorkspaceWorkingRows = async (tx: DatabaseClient) => {
    const other = await seedWorkspace(tx)
    await tx.execute(sql`
      INSERT INTO "MetaCapiEvent" ("id", "workspaceId", "channel", "integrationId", "eventName", "actionSource",
        "userData", "source", "sourceKey", "occurredAt", "capiStatus", "attempt", "createdAt", "updatedAt")
      SELECT ${other}::bigint + 500000 + n, ${other}::bigint, 'messenger', ${other}::bigint + (n % 25),
        'Purchase', 'physical_store', '{"em":["x"]}'::jsonb, 'offline', 'other-' || n,
        ${NOW.toISOString()}::timestamptz - ((n % 20000) || ' seconds')::interval,
        CASE WHEN n % 3 = 0 THEN 'pending' ELSE 'sent' END, 0, now(), now()
      FROM generate_series(1, 60000) AS g(n)
    `)
    await tx.execute(sql`ANALYZE "MetaCapiEvent"`)
  }

  /** A Meta CAPI working row (an offline send: it needs no contact inbox). */
  const seedWorkingEvent = async (
    tx: DatabaseClient,
    workspaceId: string,
    integrationId: string,
    occurredAt: Date,
    overrides: Partial<typeof schema.metaCapiEventModel.$inferInsert> = {},
  ) => {
    counter += 1
    await tx.insert(schema.metaCapiEventModel).values({
      workspaceId,
      channel: "messenger",
      integrationId,
      contactInboxId: null,
      eventName: "Purchase",
      actionSource: "physical_store",
      userData: { em: ["hashed"] },
      source: "offline",
      sourceKey: `working-${Date.now()}-${counter}`,
      occurredAt,
      capiStatus: "pending",
      ...overrides,
    })
  }

  const seedRule = async (
    tx: DatabaseClient,
    workspaceId: string,
    integrationId: string,
    enabled: boolean,
  ) => {
    await tx.insert(schema.adsConversionRuleModel).values({
      workspaceId,
      channel: "messenger",
      integrationMessengerId: integrationId,
      eventType: "lead",
      trigger: { type: "tagApplied", tagId: "1" },
      enabled,
    })
  }

  const classificationOf = async (
    tx: DatabaseClient,
    workspaceId: string,
    seeded: Seeded,
    overrides: Partial<ConversionDestinationFactsInput> = {},
  ) => {
    const rows = await conversionDestinationRepository.listInventory(
      {
        ...factsInput(workspaceId, overrides),
        sort: "operational",
        limit: 50,
      },
      tx,
    )
    return rows.find((row) => row.destinationKey === seeded.key)
  }

  test("classifies a destination from its stored setup and recent events", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const notConnected = await seedMessenger(tx, workspaceId, {
        datasetId: null,
      })
      const noSource = await seedMessenger(tx, workspaceId)
      const waiting = await seedMessenger(tx, workspaceId)
      await seedRule(tx, workspaceId, waiting.integrationId, true)
      const ready = await seedMessenger(tx, workspaceId, {
        capiLastSentAt: daysAgo(2),
      })
      await seedRule(tx, workspaceId, ready.integrationId, true)
      const disabledRuleOnly = await seedMessenger(tx, workspaceId)
      await seedRule(tx, workspaceId, disabledRuleOnly.integrationId, false)
      const testMode = await seedMessenger(tx, workspaceId, {
        capiTestEventCode: "TEST123",
        capiLastSentAt: daysAgo(2),
      })
      await seedRule(tx, workspaceId, testMode.integrationId, true)
      const reconnect = await seedMessenger(tx, workspaceId, {
        hasCapiScope: false,
      })
      const connectFailed = await seedMessenger(tx, workspaceId, {
        capiLastConnectFailedAt: daysAgo(1),
        capiLastConnectFailureCode: "failed",
      })

      const byKey = async (seeded: Seeded) =>
        (await classificationOf(tx, workspaceId, seeded))?.classification

      expect(await byKey(notConnected)).toBe("notConnected")
      expect(await byKey(noSource)).toBe("setupNotFinished")
      expect(await byKey(waiting)).toBe("waiting")
      expect(await byKey(ready)).toBe("ready")
      expect(await byKey(disabledRuleOnly)).toBe("setupNotFinished")
      expect(await byKey(testMode)).toBe("setupNotFinished")
      expect(await byKey(reconnect)).toBe("needsAttention")
      expect(await byKey(connectFailed)).toBe("needsAttention")
      const unfinished = await conversionDestinationRepository.listInventory(
        {
          ...factsInput(workspaceId),
          classification: "setupNotFinished",
          sort: "operational",
          limit: 50,
        },
        tx,
      )
      expect(unfinished.map((row) => row.destinationKey)).toContain(
        testMode.key,
      )
      const attention = await conversionDestinationRepository.listInventory(
        {
          ...factsInput(workspaceId),
          classification: "needsAttention",
          sort: "operational",
          limit: 50,
        },
        tx,
      )
      expect(attention.map((row) => row.destinationKey)).not.toContain(
        testMode.key,
      )
      const counts =
        await conversionDestinationRepository.countByClassification(
          factsInput(workspaceId),
          tx,
        )
      expect(
        counts.find((row) => row.classification === "setupNotFinished")?.count,
      ).toBe(3)
      expect(
        counts.find((row) => row.classification === "needsAttention")?.count,
      ).toBe(2)
    })
  })

  test("a flow, trigger, manual, import or offline send counts as a sending source; an Auto send does not", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const rolledUp = await seedMessenger(tx, workspaceId)
      const today = await seedMessenger(tx, workspaceId)
      const autoSend = await seedMessenger(tx, workspaceId)
      const automatic = await seedMessenger(tx, workspaceId)
      const testOnly = await seedMessenger(tx, workspaceId)
      const rolledUpAt = daysAgo(3)
      await seedEvent(tx, workspaceId, rolledUp.key, "failed", rolledUpAt, {
        originStore: "metaCapi",
        source: "trigger",
      })
      // Today is not rolled up yet: the Meta CAPI working table answers, a pending row included.
      await seedWorkingEvent(tx, workspaceId, today.integrationId, hoursAgo(1))
      await seedEvent(tx, workspaceId, autoSend.key, "failed", daysAgo(3))
      await seedEvent(tx, workspaceId, automatic.key, "failed", daysAgo(3), {
        source: "platformAutomatic",
      })
      await seedEvent(tx, workspaceId, testOnly.key, "sent", daysAgo(3), {
        originStore: "metaCapi",
        source: "manual",
        isTest: true,
      })
      // A "Send test event" row (it has a chat contact) is not a sending source.
      const [contact] = await tx
        .insert(schema.contactModel)
        .values({ workspaceId })
        .returning({ id: schema.contactModel.id })
      const [contactInbox] = await tx
        .insert(schema.contactInboxModel)
        .values({
          originalContactId: contact.id,
          contactId: contact.id,
          inboxId: testOnly.inboxId,
          channel: "messenger",
          source: "messenger",
          sourceId: `test-only-${Date.now()}`,
        })
        .returning({ id: schema.contactInboxModel.id })
      await seedWorkingEvent(
        tx,
        workspaceId,
        testOnly.integrationId,
        hoursAgo(1),
        {
          source: "manualTest",
          actionSource: "business_messaging",
          userData: null,
          contactInboxId: contactInbox.id,
          capiStatus: "sent",
        },
      )
      await conversionStatRepository.recomputeDay(
        {
          workspaceId,
          localDate: rolledUpAt.toISOString().slice(0, 10),
          timezone: "UTC",
        },
        tx,
      )

      const has = async (seeded: Seeded) =>
        (await classificationOf(tx, workspaceId, seeded))?.hasMetaCapiEvent
      expect(await has(rolledUp)).toBe(true)
      expect(await has(today)).toBe(true)
      expect(await has(autoSend)).toBe(false)
      expect(await has(automatic)).toBe(false)
      expect(await has(testOnly)).toBe(false)
      expect(
        (await classificationOf(tx, workspaceId, rolledUp))?.classification,
      ).toBe("waiting")
      expect(
        (await classificationOf(tx, workspaceId, autoSend))?.classification,
      ).toBe("setupNotFinished")
    })
  })

  test.each([
    // [sent, failed, expected]: 20 attempts with 20 % failed is the boundary.
    [16, 4, "needsAttention"],
    [17, 3, "ready"],
    [0, 19, "waiting"],
    [30, 0, "ready"],
  ] as const)("failure rate %i sent / %i failed in 24 h is %s", async (sent, failed, expected) => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const destination = await seedMessenger(tx, workspaceId, {
        capiLastSentAt: sent > 0 ? hoursAgo(2) : null,
      })
      await seedRule(tx, workspaceId, destination.integrationId, true)
      for (let index = 0; index < sent; index++) {
        await seedEvent(tx, workspaceId, destination.key, "sent", hoursAgo(2))
      }
      for (let index = 0; index < failed; index++) {
        await seedEvent(tx, workspaceId, destination.key, "failed", hoursAgo(1))
      }
      // Older than the failure window and test events are not attempts.
      await seedEvent(tx, workspaceId, destination.key, "failed", hoursAgo(30))
      await seedEvent(tx, workspaceId, destination.key, "failed", hoursAgo(1), {
        isTest: true,
      })

      expect(
        (await classificationOf(tx, workspaceId, destination))?.classification,
      ).toBe(expected)
    })
  })

  test("a failed test is unresolved until a production event succeeds after it", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const failedTest = await seedMessenger(tx, workspaceId, {
        capiLastTestedAt: daysAgo(2),
        capiLastTestFailureCode: "testFailed",
      })
      await seedRule(tx, workspaceId, failedTest.integrationId, true)
      const resolved = await seedMessenger(tx, workspaceId, {
        capiLastTestedAt: daysAgo(2),
        capiLastTestFailureCode: "testFailed",
        capiLastSentAt: daysAgo(1),
      })
      await seedRule(tx, workspaceId, resolved.integrationId, true)
      const sentBeforeTest = await seedMessenger(tx, workspaceId, {
        capiLastTestedAt: daysAgo(2),
        capiLastTestFailureCode: "testFailed",
        capiLastSentAt: daysAgo(5),
      })
      await seedRule(tx, workspaceId, sentBeforeTest.integrationId, true)

      expect(
        (await classificationOf(tx, workspaceId, failedTest))?.classification,
      ).toBe("needsAttention")
      expect(
        (await classificationOf(tx, workspaceId, resolved))?.classification,
      ).toBe("ready")
      expect(
        (await classificationOf(tx, workspaceId, sentBeforeTest))
          ?.classification,
      ).toBe("needsAttention")
    })
  })

  test("an unsupported Instagram login and an unset-up WhatsApp number are unavailable", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const inboxId = await seedInbox(tx, workspaceId)
      await tx.insert(schema.integrationInstagramModel).values({
        auth: {},
        igId: `ig-${Date.now()}`,
        pageId: `ig-page-${Date.now()}`,
        name: "IG",
        username: "ig_user",
        type: "instagram",
        conversationStarters: [],
        persistentMenus: [],
        workspaceId,
        inboxId,
      })
      const whatsappInboxId = await seedInbox(tx, workspaceId)
      await tx.insert(schema.integrationWhatsappModel).values({
        auth: {},
        phoneNumberId: `pn-${Date.now()}`,
        wabaId: "waba-1",
        businessId: "biz-1",
        name: "WA",
        displayPhoneNumber: "+84 90",
        workspaceId,
        inboxId: whatsappInboxId,
      })

      const rows = await conversionDestinationRepository.listInventory(
        {
          ...factsInput(workspaceId, { whatsappConfigured: false }),
          sort: "operational",
          limit: 50,
        },
        tx,
      )
      expect(rows.map((row) => [row.channel, row.classification])).toEqual(
        expect.arrayContaining([
          ["instagram", "unavailable"],
          ["whatsapp", "unavailable"],
        ]),
      )
      const configured = await conversionDestinationRepository.listInventory(
        { ...factsInput(workspaceId), sort: "operational", limit: 50 },
        tx,
      )
      expect(
        configured.find((row) => row.channel === "whatsapp")?.classification,
      ).toBe("notConnected")
    })
  })

  const seedAdCustomer = async (
    tx: DatabaseClient,
    workspaceId: string,
    inboxId: string,
    touches: {
      occurredAt: Date
      adId?: string | null
      provider?: "meta" | "google"
      type?: "ad" | "refLink"
    }[],
  ) => {
    counter += 1
    const [contact] = await tx
      .insert(schema.contactModel)
      .values({ workspaceId })
      .returning({ id: schema.contactModel.id })
    const [contactInbox] = await tx
      .insert(schema.contactInboxModel)
      .values({
        originalContactId: contact.id,
        contactId: contact.id,
        inboxId,
        channel: "messenger",
        source: "messenger",
        sourceId: `ad-customer-${Date.now()}-${counter}`,
      })
      .returning({ id: schema.contactInboxModel.id })
    for (const [index, touch] of touches.entries()) {
      await tx.insert(schema.contactReferralEventModel).values({
        workspaceId,
        contactId: contact.id,
        contactInboxId: contactInbox.id,
        channel: "messenger",
        type: touch.type ?? "ad",
        provider: touch.provider ?? "meta",
        occurredAt: touch.occurredAt,
        adId: touch.adId === undefined ? "ad-1" : touch.adId,
        dedupKey: `touch-${counter}-${index}`,
      })
    }
  }

  test("counts distinct ad customers per inbox, a click without an ad id included", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const destination = await seedMessenger(tx, workspaceId)
      const other = await seedMessenger(tx, workspaceId)
      // Two touches, one contact.
      await seedAdCustomer(tx, workspaceId, destination.inboxId, [
        { occurredAt: daysAgo(1) },
        { occurredAt: daysAgo(2) },
      ])
      // A CTWA click with no ad id still counts, inside 30 but outside 7 days.
      await seedAdCustomer(tx, workspaceId, destination.inboxId, [
        { occurredAt: daysAgo(20), adId: null },
      ])
      // Not counted: too old, Google, not an ad touch.
      await seedAdCustomer(tx, workspaceId, destination.inboxId, [
        { occurredAt: daysAgo(40) },
      ])
      await seedAdCustomer(tx, workspaceId, destination.inboxId, [
        { occurredAt: daysAgo(1), provider: "google" },
      ])
      await seedAdCustomer(tx, workspaceId, destination.inboxId, [
        { occurredAt: daysAgo(1), type: "refLink" },
      ])
      await seedAdCustomer(tx, workspaceId, other.inboxId, [
        { occurredAt: daysAgo(3) },
      ])

      const row = await classificationOf(tx, workspaceId, destination)
      expect(row).toMatchObject({ adCustomers7d: 1, adCustomers30d: 2 })
      expect(
        (await classificationOf(tx, workspaceId, other))?.adCustomers30d,
      ).toBe(1)
    })
  })

  test("every page boundary matches the fully ordered list, for both sorts", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      // A spread of classes and ad-customer counts, with ties on every key.
      for (let index = 0; index < 14; index++) {
        const destination = await seedMessenger(tx, workspaceId, {
          datasetId: index % 5 === 0 ? null : "dataset-1",
          capiTestEventCode: index % 4 === 1 ? "TEST" : null,
        })
        if (index % 3 === 0) {
          await seedRule(tx, workspaceId, destination.integrationId, true)
        }
        for (let customer = 0; customer < index % 4; customer++) {
          await seedAdCustomer(tx, workspaceId, destination.inboxId, [
            { occurredAt: daysAgo(2) },
          ])
        }
        if (index % 2 === 0) {
          await seedEvent(
            tx,
            workspaceId,
            destination.key,
            "failed",
            hoursAgo(1),
          )
        }
      }

      for (const sort of ["operational", "adCustomers"] as const) {
        const all = await conversionDestinationRepository.listInventory(
          { ...factsInput(workspaceId), sort, limit: 50 },
          tx,
        )
        expect(all).toHaveLength(14)
        const position = (row: ConversionDestinationRow) => ({
          classRank: row.classRank,
          adCustomers30d: row.adCustomers30d,
          failures24h: row.failures24h,
          destinationKey: row.destinationKey,
        })
        for (let index = 1; index < all.length; index++) {
          const previous = all[index - 1]
          const current = all[index]
          expect(
            compareConversionDestinationPositions(
              sort,
              position(previous as ConversionDestinationRow),
              position(current as ConversionDestinationRow),
            ),
          ).toBeLessThan(0)
        }

        const paged: string[] = []
        let after: ReturnType<typeof position> | undefined
        for (let guard = 0; guard < 10; guard++) {
          const page = await conversionDestinationRepository.listInventory(
            { ...factsInput(workspaceId), sort, limit: 4, after },
            tx,
          )
          paged.push(...page.map((row) => row.destinationKey))
          const last = page.at(-1)
          if (page.length < 4 || !last) {
            break
          }
          after = position(last)
        }
        expect(paged).toEqual(all.map((row) => row.destinationKey))
      }
    })
  })

  test("filters by classification, channel, ad customers and name", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const notConnected = await seedMessenger(tx, workspaceId, {
        datasetId: null,
        name: "Alpha Shop",
      })
      await seedMessenger(tx, workspaceId, { name: "Beta_Shop" })
      await seedAdCustomer(tx, workspaceId, notConnected.inboxId, [
        { occurredAt: daysAgo(1) },
      ])
      const list = (filters: object) =>
        conversionDestinationRepository.listInventory(
          {
            ...factsInput(workspaceId),
            sort: "operational",
            limit: 50,
            ...filters,
          },
          tx,
        )

      expect(
        (await list({ classification: "notConnected" })).map((row) => row.name),
      ).toEqual(["Alpha Shop"])
      expect(
        (await list({ hasAdCustomers: true })).map((row) => row.name),
      ).toEqual(["Alpha Shop"])
      expect(await list({ channel: "whatsapp" })).toHaveLength(0)
      // `_` is a literal, not a wildcard.
      expect((await list({ search: "a_sh" })).map((row) => row.name)).toEqual([
        "Beta_Shop",
      ])
    })
  })

  test("connected keeps only the supported destinations a send accepts", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      await seedMessenger(tx, workspaceId, { name: "Sendable" })
      await seedMessenger(tx, workspaceId, {
        datasetId: null,
        name: "No dataset",
      })
      const instagramInboxId = await seedInbox(tx, workspaceId)
      await tx.insert(schema.integrationInstagramModel).values({
        auth: {},
        igId: `ig-${Date.now()}`,
        pageId: `ig-page-${Date.now()}`,
        name: "Unsupported login",
        username: "ig_user",
        type: "instagram",
        conversationStarters: [],
        persistentMenus: [],
        workspaceId,
        inboxId: instagramInboxId,
        datasetId: "ds-ig",
        hasCapiScope: true,
      })

      const names = async (connected?: boolean) =>
        (
          await conversionDestinationRepository.listInventory(
            {
              ...factsInput(workspaceId),
              sort: "operational",
              limit: 50,
              connected,
            },
            tx,
          )
        )
          .map((row) => row.name)
          .sort()

      expect(await names(true)).toEqual(["Sendable"])
      expect(await names()).toEqual([
        "No dataset",
        "Sendable",
        "Unsupported login",
      ])
    })
  })

  test("listByKeys returns the inventory rows of those keys and counts add up", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const first = await seedMessenger(tx, workspaceId)
      await seedMessenger(tx, workspaceId, { datasetId: null })
      const inventory = await conversionDestinationRepository.listInventory(
        { ...factsInput(workspaceId), sort: "operational", limit: 50 },
        tx,
      )
      const byKeys = await conversionDestinationRepository.listByKeys(
        {
          ...factsInput(workspaceId),
          keys: [{ channel: "messenger", inboxId: first.inboxId }],
        },
        tx,
      )
      expect(byKeys).toEqual([
        inventory.find((row) => row.destinationKey === first.key),
      ])
      expect(
        await conversionDestinationRepository.listByKeys(
          { ...factsInput(workspaceId), keys: [] },
          tx,
        ),
      ).toEqual([])

      const counts =
        await conversionDestinationRepository.countByClassification(
          factsInput(workspaceId),
          tx,
        )
      expect(counts.reduce((sum, row) => sum + row.count, 0)).toBe(
        inventory.length,
      )
    })
  })

  test("does not read another workspace's destinations, events or customers", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const otherWorkspaceId = await seedWorkspace(tx)
      const mine = await seedMessenger(tx, workspaceId)
      const theirs = await seedMessenger(tx, otherWorkspaceId)
      await seedEvent(tx, otherWorkspaceId, mine.key, "sent", daysAgo(1))
      await seedAdCustomer(tx, otherWorkspaceId, mine.inboxId, [
        { occurredAt: daysAgo(1) },
      ])

      const rows = await conversionDestinationRepository.listInventory(
        { ...factsInput(workspaceId), sort: "operational", limit: 50 },
        tx,
      )
      expect(rows.map((row) => row.destinationKey)).toEqual([mine.key])
      expect(rows[0]).toMatchObject({ adCustomers30d: 0, lastSentAt: null })
      expect(rows.map((row) => row.destinationKey)).not.toContain(theirs.key)
    })
  })

  test("the inventory plan reads events through the destination index (EXPLAIN ANALYZE)", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const destinations: Seeded[] = []
      for (let index = 0; index < 20; index++) {
        destinations.push(await seedMessenger(tx, workspaceId))
      }
      // 20 destinations x 600 events: more than the 500-row sample each.
      await tx.execute(sql`
        INSERT INTO "ConversionEvent" ("id", "occurredAt", "workspaceId", "originStore", "originId", "platform",
          "destinationKey", "channel", "event", "providerEventName", "source", "rawSource", "status", "recordedAt")
        SELECT 'mc_plan_' || d.i || '_' || e.n, ${NOW.toISOString()}::timestamptz - (e.n || ' minutes')::interval,
          ${workspaceId}::bigint, 'metaCapi', d.i || '_' || e.n, 'meta', d.key, 'messenger', 'purchase', 'Purchase',
          'autoSend', 'rule', CASE WHEN e.n % 7 = 0 THEN 'failed' ELSE 'sent' END::"conversionStatus",
          ${NOW.toISOString()}::timestamptz - (e.n || ' minutes')::interval
        FROM unnest(ARRAY[${sql.join(
          destinations.map((d) => sql`${d.key}`),
          sql`, `,
        )}]::text[]) WITH ORDINALITY AS d(key, i),
          generate_series(1, ${EVENTS_PER_DESTINATION}::int) AS e(n)
      `)
      await tx.execute(sql`ANALYZE "ConversionEvent"`)
      const plan = await tx.execute<{
        "QUERY PLAN": { Plan: SeqScanNode }[]
      }>(sql`
        EXPLAIN (ANALYZE, FORMAT JSON)
        SELECT e.status FROM "ConversionEvent" e
        WHERE e."workspaceId" = ${workspaceId}::bigint AND e."destinationKey" = ${destinations[0]?.key}
          AND e."occurredAt" >= ${daysAgo(30).toISOString()}::timestamptz AND NOT e."isTest"
        ORDER BY e."occurredAt" DESC LIMIT 500
      `)
      const root = plan.rows[0]?.["QUERY PLAN"][0]?.Plan ?? {}
      // The per-destination sample is an index scan bounded by its LIMIT. The
      // range can also cover other chunks holding a few committed rows, where
      // the planner may legitimately pick a cheap sequential scan: what must
      // never happen is a sequential scan over the seeded rows (20 x 600).
      expect(JSON.stringify(root)).toMatch(DESTINATION_INDEX)
      expect(seqScanRowsExamined(root)).toBeLessThan(EVENTS_PER_DESTINATION)

      const rows = await conversionDestinationRepository.listInventory(
        { ...factsInput(workspaceId), sort: "operational", limit: 50 },
        tx,
      )
      expect(rows).toHaveLength(20)
      expect(rows[0]?.attempts24h).toBeLessThanOrEqual(500)
    })
  })

  test("the 30-day ad-customer aggregate uses the ad-customer index (EXPLAIN ANALYZE)", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const destination = await seedMessenger(tx, workspaceId)
      const contactInboxIds: string[] = []
      for (let index = 0; index < 40; index++) {
        counter += 1
        const [contact] = await tx
          .insert(schema.contactModel)
          .values({ workspaceId })
          .returning({ id: schema.contactModel.id })
        const [contactInbox] = await tx
          .insert(schema.contactInboxModel)
          .values({
            originalContactId: contact.id,
            contactId: contact.id,
            inboxId: destination.inboxId,
            channel: "messenger",
            source: "messenger",
            sourceId: `plan-${Date.now()}-${counter}`,
          })
          .returning({ id: schema.contactInboxModel.id })
        contactInboxIds.push(contactInbox.id)
      }
      await tx.execute(sql`
        INSERT INTO "ContactReferralEvent" ("id", "workspaceId", "contactId", "contactInboxId", "channel", "type",
          "provider", "occurredAt", "adId", "dedupKey")
        SELECT ${workspaceId}::bigint + n, ${workspaceId}::bigint, ci."contactId", ci.id, 'messenger',
          CASE WHEN n % 10 = 0 THEN 'refLink' ELSE 'ad' END, 'meta',
          ${NOW.toISOString()}::timestamptz - ((n % 90) || ' days')::interval, 'ad-' || (n % 7), 'plan-' || n
        FROM generate_series(1, 20000) AS g(n)
        JOIN "ContactInbox" ci ON ci.id = (ARRAY[${sql.join(
          contactInboxIds.map((id) => sql`${id}::bigint`),
          sql`, `,
        )}])[(n % 40) + 1]
      `)
      await tx.execute(sql`ANALYZE "ContactReferralEvent"`)
      const plan = await tx.execute<{ "QUERY PLAN": string }>(sql`
        EXPLAIN (ANALYZE, BUFFERS)
        SELECT ci."inboxId", count(DISTINCT e."contactId") FILTER (WHERE e."occurredAt" >= ${daysAgo(7).toISOString()}::timestamptz),
          count(DISTINCT e."contactId")
        FROM "ContactReferralEvent" e JOIN "ContactInbox" ci ON ci.id = e."contactInboxId"
        WHERE e."workspaceId" = ${workspaceId}::bigint AND e."type" = 'ad' AND e."provider" = 'meta'
          AND e."occurredAt" >= ${daysAgo(30).toISOString()}::timestamptz
        GROUP BY ci."inboxId"
      `)
      const text = plan.rows.map((row) => row["QUERY PLAN"]).join("\n")
      expect(text).toContain(
        "ContactReferralEvent_workspaceId_provider_adCustomer_idx",
      )
      expect(text).not.toMatch(SEQ_SCAN_ON_REFERRALS)

      const [row] = await conversionDestinationRepository.listInventory(
        { ...factsInput(workspaceId), sort: "operational", limit: 5 },
        tx,
      )
      // 4 of the 40 customers only ever have `refLink` touches (every tenth row), which are not ads.
      expect(row?.adCustomers30d).toBe(36)
    })
  })

  test("the failure rate reads the newest attempts of the window, skips and tests do not use the sample", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const destination = await seedMessenger(tx, workspaceId)
      // Oldest first: 20 sent, then 5 failed (the newest attempts).
      for (let index = 0; index < 20; index++) {
        await seedEvent(
          tx,
          workspaceId,
          destination.key,
          "sent",
          hoursAgo(20 - index / 100),
        )
      }
      for (let index = 0; index < 5; index++) {
        await seedEvent(
          tx,
          workspaceId,
          destination.key,
          "failed",
          hoursAgo(2 - index / 100),
        )
      }
      // Newer rows that are not production attempts must not push attempts out of the sample.
      for (let index = 0; index < 30; index++) {
        await seedEvent(
          tx,
          workspaceId,
          destination.key,
          "skipped",
          hoursAgo(1),
        )
      }
      await seedEvent(tx, workspaceId, destination.key, "failed", hoursAgo(1), {
        isTest: true,
      })

      const [row] = await conversionDestinationRepository.listInventory(
        {
          ...factsInput(workspaceId, { eventSampleLimit: 25 }),
          sort: "operational",
          limit: 5,
        },
        tx,
      )
      expect(row).toMatchObject({ attempts24h: 25, failures24h: 5 })
      const [capped] = await conversionDestinationRepository.listInventory(
        {
          ...factsInput(workspaceId, { eventSampleLimit: 10 }),
          sort: "operational",
          limit: 5,
        },
        tx,
      )
      // The newest 10 attempts are the 5 failures and 5 of the successes.
      expect(capped).toMatchObject({ attempts24h: 10, failures24h: 5 })
    })
  })

  test("an old sale delivered today is a send of today: the failure window follows the delivery time", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const destination = await seedMessenger(tx, workspaceId)
      await seedRule(tx, workspaceId, destination.integrationId, true)
      const deliveredAt = hoursAgo(2)
      // Happened 40 days ago (before the reporting window), delivered 2 hours ago.
      await seedEvent(tx, workspaceId, destination.key, "sent", daysAgo(40), {
        recordedAt: deliveredAt,
      })
      // Happened 3 hours ago but was delivered long before the failure window: not an attempt of it.
      await seedEvent(tx, workspaceId, destination.key, "failed", hoursAgo(3), {
        recordedAt: daysAgo(10),
      })

      const [row] = await conversionDestinationRepository.listInventory(
        { ...factsInput(workspaceId), sort: "operational", limit: 5 },
        tx,
      )

      expect(row).toMatchObject({ attempts24h: 1, failures24h: 0 })
    })
  })

  test("the last sent is the integration's stored value, never read from the event history", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const stored = daysAgo(3)
      const withColumn = await seedMessenger(tx, workspaceId, {
        capiLastSentAt: stored,
      })
      await seedRule(tx, workspaceId, withColumn.integrationId, true)
      // A production sent event in the history alone does not make a destination "ready".
      const historyOnly = await seedMessenger(tx, workspaceId)
      await seedRule(tx, workspaceId, historyOnly.integrationId, true)
      await seedEvent(tx, workspaceId, historyOnly.key, "sent", daysAgo(1))

      expect(await classificationOf(tx, workspaceId, withColumn)).toMatchObject(
        {
          classification: "ready",
          lastSentAt: stored,
        },
      )
      expect(
        await classificationOf(tx, workspaceId, historyOnly),
      ).toMatchObject({ classification: "waiting", lastSentAt: null })
    })
  })

  test("a stored last sent older than the reporting window is not a recent send", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const stale = await seedMessenger(tx, workspaceId, {
        capiLastSentAt: daysAgo(45),
      })
      await seedRule(tx, workspaceId, stale.integrationId, true)

      expect(await classificationOf(tx, workspaceId, stale)).toMatchObject({
        classification: "waiting",
        lastSentAt: null,
      })
    })
  })

  test.each([
    "listInventory",
    "listByKeys",
    "countByClassification",
  ] as const)("%s runs under the statement timeout", async (method) => {
    const statements: string[] = []
    const inner = {
      execute: (query: SQL) => {
        const text = new PgDialect().sqlToQuery(query).sql
        statements.push(text)
        // The helper reads the transaction's current cap first to restore it.
        return Promise.resolve({
          rows: text.includes("current_setting") ? [{ value: "0" }] : [],
        })
      },
    }
    const tx = {
      transaction: async (fn: (client: unknown) => unknown) => await fn(inner),
    }
    const input = factsInput("1")

    await conversionDestinationRepository[method](
      {
        ...input,
        sort: "operational",
        limit: 1,
        keys: [{ channel: "messenger", inboxId: "1" }],
      } as never,
      tx as never,
    )

    expect(statements).toHaveLength(4)
    expect(statements[1]).toBe("SET LOCAL statement_timeout = '5s'")
    expect(statements[3]).toContain("set_config('statement_timeout'")
  })

  test("a hot destination whose newest events are all skipped keeps its stored last sent and its flow sources (EXPLAIN ANALYZE)", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const other = await seedWorkspace(tx)
      const sentAt = daysAgo(12)
      const destination = await seedMessenger(tx, workspaceId, {
        capiLastSentAt: sentAt,
      })
      await seedRule(tx, workspaceId, destination.integrationId, true)
      const flowOnly = await seedMessenger(tx, workspaceId)
      // 3,000 newer skipped events for it, and 3,000 events of another workspace on the same key.
      await tx.execute(sql`
        INSERT INTO "ConversionEvent" ("id", "occurredAt", "workspaceId", "originStore", "originId", "platform",
          "destinationKey", "channel", "event", "providerEventName", "source", "rawSource", "status", "recordedAt")
        SELECT 'mc_hot_' || w.id || '_' || n, ${NOW.toISOString()}::timestamptz - (n || ' minutes')::interval, w.id,
          'adsConversion', w.id || '_' || n, 'meta', ${destination.key}, 'messenger', 'purchase', 'Purchase', 'autoSend',
          'rule', 'skipped', ${NOW.toISOString()}::timestamptz
        FROM (VALUES (${workspaceId}::bigint), (${other}::bigint)) AS w(id), generate_series(1, ${SEEDED_HOT_EVENTS / 2}::int) AS g(n)
      `)
      await seedEvent(tx, workspaceId, flowOnly.key, "failed", daysAgo(3), {
        originStore: "metaCapi",
        source: "flow",
      })
      await conversionStatRepository.recomputeDay(
        {
          workspaceId,
          localDate: daysAgo(3).toISOString().slice(0, 10),
          timezone: "UTC",
        },
        tx,
      )
      await tx.execute(sql`ANALYZE "ConversionEvent"`)

      const row = await classificationOf(tx, workspaceId, destination)
      expect(row?.lastSentAt?.getTime()).toBe(sentAt.getTime())
      expect(row?.classification).toBe("ready")
      expect(
        (await classificationOf(tx, workspaceId, flowOnly))?.hasMetaCapiEvent,
      ).toBe(true)
    })
  })

  test("the lifetime counts of a page read only those destinations' stats, index only (EXPLAIN ANALYZE)", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const other = await seedWorkspace(tx)
      await tx.execute(sql`
        INSERT INTO "ConversionDailyStat" ("workspaceId", "period", "localDate", "destinationKey", "platform", "event",
          "source", "status", "currency", "count", "valueSum")
        SELECT w.id, 'day', DATE '2026-01-01' + d.n, 'meta:messenger:' || k.n, 'meta', 'purchase', 'autoSend', s.status::"conversionStatus", 'USD', 1, 1
        FROM (VALUES (${workspaceId}::bigint), (${other}::bigint)) AS w(id), generate_series(0, 199) AS d(n),
          generate_series(1, 100) AS k(n), (VALUES ('sent'), ('failed')) AS s(status)
      `)
      await tx.execute(sql`ANALYZE "ConversionDailyStat"`)
      const keys = ["meta:messenger:1", "meta:messenger:2", "meta:messenger:3"]

      const lifetimeQuery = sql`
        SELECT "destinationKey", "status", SUM("count")::bigint FROM "ConversionDailyStat"
        WHERE "workspaceId" = ${workspaceId}::bigint AND "destinationKey" IN (${sql.join(
          keys.map((key) => sql`${key}`),
          sql`, `,
        )})
        GROUP BY "destinationKey", "status"`
      const text = await explainText(tx, lifetimeQuery)

      expect(text).toContain(
        'Index Only Scan using "ConversionDailyStat_workspaceId_destinationKey_status_count_idx"',
      )
      // A sequential scan of the stat table would read all 80,000 seeded rows.
      expect(
        seqScanRowsExamined(await explainPlanNode(tx, lifetimeQuery)),
      ).toBeLessThan(LIFETIME_PAGE_ROWS)
      // 3 destinations x 200 days x 2 statuses; the other 97 destinations and workspace are not read.
      expect(Number(INDEX_SCAN_ROWS.exec(text)?.[1])).toBe(1200)
    })
  })

  test("the failure rate reads the newest attempts through ordered index scans, not the whole window (EXPLAIN ANALYZE)", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const destination = await seedMessenger(tx, workspaceId)
      await seedRule(tx, workspaceId, destination.integrationId, true)
      // Sent every 10 s and failed every minute for a day: 8,640 + 1,440 rows, then 3,000 skipped ones.
      await tx.execute(sql`
        INSERT INTO "ConversionEvent" ("id", "occurredAt", "workspaceId", "originStore", "originId", "platform",
          "destinationKey", "channel", "event", "providerEventName", "source", "rawSource", "status", "recordedAt")
        SELECT 'mc_fr_' || k.status || n, ${NOW.toISOString()}::timestamptz - (n * k.every || ' seconds')::interval,
          ${workspaceId}::bigint, 'adsConversion', k.status || n, 'meta', ${destination.key}, 'messenger', 'purchase',
          'Purchase', 'autoSend', 'rule', k.status::"conversionStatus",
          -- Delivered when it happened: the failure window reads the delivery time (recordedAt).
          ${NOW.toISOString()}::timestamptz - (n * k.every || ' seconds')::interval
        FROM (VALUES ('sent', 10, 8640), ('failed', 60, 1440), ('skipped', 5, 3000)) AS k(status, every, total),
          LATERAL generate_series(1, k.total) AS g(n)
      `)
      // Other workspaces' events of the same day, so a time-only index is no shortcut.
      const noisy = await seedWorkspace(tx)
      await tx.execute(sql`
        INSERT INTO "ConversionEvent" ("id", "occurredAt", "workspaceId", "originStore", "originId", "platform",
          "destinationKey", "channel", "event", "providerEventName", "source", "rawSource", "status", "recordedAt")
        SELECT 'mc_noise_' || n, ${NOW.toISOString()}::timestamptz - (n * 2 || ' seconds')::interval, ${noisy}::bigint,
          'adsConversion', 'noise' || n, 'meta', 'meta:messenger:' || (n % 40), 'messenger', 'purchase', 'Purchase',
          'autoSend', 'rule', CASE WHEN n % 2 = 0 THEN 'sent' ELSE 'failed' END::"conversionStatus",
          ${NOW.toISOString()}::timestamptz - (n * 2 || ' seconds')::interval
        FROM generate_series(1, 40000) AS g(n)
      `)
      await tx.execute(sql`ANALYZE "ConversionEvent"`)

      // The newest 500 attempts, computed independently of the SQL.
      const attempts = [
        ...Array.from({ length: 8640 }, (_, index) => ({
          at: (index + 1) * 10,
          status: "sent",
        })),
        ...Array.from({ length: 1440 }, (_, index) => ({
          at: (index + 1) * 60,
          status: "failed",
        })),
      ]
        .sort((a, b) => a.at - b.at)
        .slice(0, 500)
      const failed = attempts.filter(
        (attempt) => attempt.status === "failed",
      ).length

      const [row] = await conversionDestinationRepository.listInventory(
        { ...factsInput(workspaceId), sort: "operational", limit: 5 },
        tx,
      )
      expect(row).toMatchObject({ attempts24h: 500, failures24h: failed })

      const branch = (
        status: string,
      ) => sql`(SELECT e.status, e."recordedAt" FROM "ConversionEvent" e
        WHERE e."workspaceId" = ${workspaceId}::bigint AND e."destinationKey" = ${destination.key}
          AND e.status = ${status} AND e."isTest" = false AND e."recordedAt" >= ${hoursAgo(24).toISOString()}::timestamptz
          AND e."occurredAt" >= ${new Date(hoursAgo(24).getTime() - 62 * DAY_MS).toISOString()}::timestamptz
        ORDER BY e."recordedAt" DESC LIMIT 500)`
      const failureRateQuery = sql`SELECT count(*) FROM (SELECT u.status FROM (${branch("sent")} UNION ALL ${branch("failed")}) u
          ORDER BY u."recordedAt" DESC LIMIT 500) a`
      const text = await explainText(tx, failureRateQuery)

      // The 10,080-row window is never read sequentially (at most the 2 x 500 sample).
      expect(
        seqScanRowsExamined(await explainPlanNode(tx, failureRateQuery)),
      ).toBeLessThanOrEqual(1000)
      // Both statuses are ordered scans of the status-first recordedAt index (not index-only: the occurredAt chunk bound is a filter on the heap row),
      // one per status in every chunk the occurredAt bound reaches; the row bounds below keep the merged read at 2 x 500.
      const statusScans = text.match(STATUS_INDEX_ONLY_SCAN) ?? []
      expect(statusScans.length).toBeGreaterThanOrEqual(2)
      expect(statusScans.length % 2).toBe(0)
      // Each status is an ordered scan cut at 500: at most 2 x 500 index rows, never the 10,080 of the window.
      const scanned = [...text.matchAll(INDEX_SCAN_ROWS_ALL)].reduce(
        (sum, match) => sum + Number(match[1]),
        0,
      )
      expect(scanned).toBeLessThanOrEqual(1000)
      expect(scanned).toBeGreaterThan(0)
      // The one Sort is the final cut of the 1,000 merged rows.
      const sorted = [...text.matchAll(SORT_INPUT_ROWS)].map((match) =>
        Number(match[1]),
      )
      expect(Math.max(0, ...sorted)).toBeLessThanOrEqual(1000)
    })
  })

  test("the sending-source probe reads one destination's rolled-up days and today's raw rows, however many Auto send events exist (EXPLAIN ANALYZE)", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const destination = await seedMessenger(tx, workspaceId)
      const others: Seeded[] = []
      for (let index = 0; index < 5; index++) {
        others.push(await seedMessenger(tx, workspaceId))
      }
      // 20,000 Auto send events over 30 days for the destination, none a flow/trigger/manual send.
      await tx.execute(sql`
        INSERT INTO "ConversionEvent" ("id", "occurredAt", "workspaceId", "originStore", "originId", "platform",
          "destinationKey", "channel", "event", "providerEventName", "source", "rawSource", "status", "recordedAt")
        SELECT 'mc_probe_' || n, ${NOW.toISOString()}::timestamptz - (n * 130 || ' seconds')::interval,
          ${workspaceId}::bigint, 'adsConversion', n::text, 'meta', ${destination.key}, 'messenger', 'purchase',
          'Purchase', 'autoSend', 'rule', 'sent', ${NOW.toISOString()}::timestamptz
        FROM generate_series(1, 20000) AS g(n)
      `)
      // Plenty of Meta CAPI rows elsewhere, so the origin index is no shortcut for this probe.
      const elsewhere = await seedWorkspace(tx)
      await tx.execute(sql`
        INSERT INTO "ConversionEvent" ("id", "occurredAt", "workspaceId", "originStore", "originId", "platform",
          "destinationKey", "channel", "event", "providerEventName", "source", "rawSource", "status", "recordedAt")
        SELECT 'mc_else_' || n, ${NOW.toISOString()}::timestamptz - (n * 60 || ' seconds')::interval,
          ${elsewhere}::bigint, 'metaCapi', 'else' || n, 'meta', 'meta:messenger:' || (n % 50), 'messenger', 'purchase',
          'Purchase', 'flow', 'flowStep', 'sent', ${NOW.toISOString()}::timestamptz
        FROM generate_series(1, 30000) AS g(n)
      `)
      // The workspace's other destinations have rolled-up days of every source: 30 days x 5 sources each.
      await tx.execute(sql`
        INSERT INTO "ConversionDailyStat" ("workspaceId", "period", "localDate", "destinationKey", "platform", "event",
          "source", "status", "currency", "count", "valueSum")
        SELECT ${workspaceId}::bigint, 'day', DATE '2026-11-04' + d.n, k.key, 'meta', 'purchase', s.source::"conversionSource",
          'sent', 'USD', 1, 1
        FROM generate_series(0, 29) AS d(n), unnest(ARRAY[${sql.join(
          others.map((other) => sql`${other.key}`),
          sql`, `,
        )}]::text[]) AS k(key), (VALUES ('flow'), ('autoSend'), ('manual'), ('platformAutomatic'), ('trigger')) AS s(source)
      `)
      await conversionStatRepository.recomputeDay(
        { workspaceId, localDate: "2026-12-03", timezone: "UTC" },
        tx,
      )
      await tx.execute(sql`ANALYZE "ConversionEvent"`)
      await tx.execute(sql`ANALYZE "ConversionDailyStat"`)

      const row = await classificationOf(tx, workspaceId, destination)
      expect(row).toMatchObject({
        hasMetaCapiEvent: false,
        classification: "setupNotFinished",
      })

      const statProbeQuery = sql`SELECT EXISTS (SELECT 1 FROM "ConversionDailyStat" st
          WHERE st."workspaceId" = ${workspaceId}::bigint AND st."destinationKey" = ${destination.key}
            AND st.period = 'day' AND st."localDate" >= DATE '2026-11-04'
            AND st.source IN ('flow', 'trigger', 'manual', 'import', 'offline'))`
      const statProbe = await explainText(tx, statProbeQuery)
      // The destination's integration has 20,000 finished working rows from before the window and from
      // inside it (a flow to a large audience), and none in flight; another integration has 6,000 more.
      await tx.execute(sql`
        INSERT INTO "MetaCapiEvent" ("id", "workspaceId", "channel", "integrationId", "eventName", "actionSource",
          "userData", "source", "sourceKey", "occurredAt", "capiStatus", "attempt", "createdAt", "updatedAt")
        SELECT ${workspaceId}::bigint + 100000 + n + i.id * 1000000, ${workspaceId}::bigint, 'messenger', i.integration,
          'Purchase', 'physical_store', '{"em":["x"]}'::jsonb, 'offline', 'older-' || i.id || '-' || n,
          ${NOW.toISOString()}::timestamptz - ((n * 200) || ' seconds')::interval, 'sent', 0, now(), now()
        FROM (VALUES (1, ${destination.integrationId}::bigint, 20000), (2, ${others[0]?.integrationId}::bigint, 6000))
          AS i(id, integration, total), LATERAL generate_series(1, i.total) AS g(n)
      `)
      await tx.execute(sql`ANALYZE "MetaCapiEvent"`)
      // The real query, with other workspaces' working rows beside ours.
      await seedOtherWorkspaceWorkingRows(tx)
      const inFlightProbe = await explainText(
        tx,
        sql`${conversionDestinationRankedSql(factsInput(workspaceId))} SELECT * FROM ranked`,
      )
      // Structural facts only, with the plan in the failure message: exact buffer counts move with
      // autovacuum and whatever else ran against the database.
      expect(statProbe, statProbe).toContain("Index")
      expect(statProbe, statProbe).toMatch(WORKSPACE_IN_INDEX_COND)
      // A sequential scan of the stat table would read the 750 rolled-up rows of the other destinations.
      expect(
        seqScanRowsExamined(await explainPlanNode(tx, statProbeQuery)),
        statProbe,
      ).toBeLessThan(SEEDED_OTHER_STAT_ROWS)
      // The in-flight probe reads an empty range of the in-flight index: neither the 26,000 finished
      // working rows nor the Auto send burst.
      expect(inFlightProbe, inFlightProbe).toContain(
        "MetaCapiEvent_inFlight_workspaceId_occurredAt_id_idx",
      )
      expect(inFlightProbe, inFlightProbe).toMatch(WORKSPACE_IN_INDEX_COND)
      expect(inFlightProbe, inFlightProbe).not.toContain(
        "MetaCapiEvent_channel_integrationId_idx",
      )
      expect(inFlightProbe, inFlightProbe).not.toContain("SkipScan")
      // And it is the stat or working-table answer that the facts use, whatever is in ConversionEvent today.
      expect(
        (await classificationOf(tx, workspaceId, destination))
          ?.hasMetaCapiEvent,
      ).toBe(false)
    })
  })

  test("a burst of in-flight rows is read once for all destinations, not once per destination (EXPLAIN ANALYZE)", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const destinations: Seeded[] = []
      // Connected destinations with no rule and no stats: each one needs the in-flight probe.
      for (let index = 0; index < 8; index++) {
        destinations.push(await seedMessenger(tx, workspaceId))
      }
      const [busy] = destinations
      await tx.execute(sql`
        INSERT INTO "MetaCapiEvent" ("id", "workspaceId", "channel", "integrationId", "eventName", "actionSource",
          "userData", "source", "sourceKey", "occurredAt", "capiStatus", "attempt", "createdAt", "updatedAt")
        SELECT ${workspaceId}::bigint + 100000 + n, ${workspaceId}::bigint, 'messenger', ${busy?.integrationId}::bigint,
          'Purchase', 'physical_store', '{"em":["x"]}'::jsonb, 'offline', 'burst-' || n,
          ${NOW.toISOString()}::timestamptz - (n || ' seconds')::interval, 'pending', 0, now(), now()
        FROM generate_series(1, 30000) AS g(n)
      `)
      await seedOtherWorkspaceWorkingRows(tx)

      const text = await explainText(
        tx,
        sql`${conversionDestinationRankedSql(factsInput(workspaceId))} SELECT * FROM ranked`,
      )

      // One scan of the working table, run once, feeding a shared CTE; not one scan per destination.
      const scans = [...text.matchAll(WORKING_TABLE_SCAN)]
      expect(scans).toHaveLength(1)
      expect(scans[0]?.[1]).toBe("1")
      expect(text).toContain("CTE inflight")
      // Through the workspace's in-flight index, never the all-workspaces (channel, integration) one.
      expect(text).toContain(
        "MetaCapiEvent_inFlight_workspaceId_occurredAt_id_idx",
      )
      expect(text).toMatch(WORKSPACE_IN_INDEX_COND)
      expect(text).not.toContain("MetaCapiEvent_channel_integrationId_idx")
      expect(text).not.toContain("SkipScan")
      // And the busiest destination is found without its 30,000 rows being read 8 times over.
      const rows = await conversionDestinationRepository.listInventory(
        { ...factsInput(workspaceId), sort: "operational", limit: 20 },
        tx,
      )
      expect(
        rows
          .filter((row) => row.hasMetaCapiEvent)
          .map((row) => row.destinationKey),
      ).toEqual([busy?.key])
    })
  })

  test("the probe is only asked for connected, supported destinations with no enabled rule", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const notConnected = await seedMessenger(tx, workspaceId, {
        datasetId: null,
      })
      const connected = await seedMessenger(tx, workspaceId)
      for (const destination of [notConnected, connected]) {
        await seedWorkingEvent(
          tx,
          workspaceId,
          destination.integrationId,
          hoursAgo(1),
        )
      }

      expect(
        (await classificationOf(tx, workspaceId, notConnected))
          ?.hasMetaCapiEvent,
      ).toBe(false)
      expect(
        (await classificationOf(tx, workspaceId, connected))?.hasMetaCapiEvent,
      ).toBe(true)
    })
  })
})
