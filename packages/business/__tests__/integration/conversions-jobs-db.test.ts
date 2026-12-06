// @vitest-environment node

/**
 * The Conversions scheduled jobs against a real database: the stat rollup (exact
 * local days in +05:45 and across a DST change), the monthly fold and 10-year
 * delete, the resumable history backfill and its `doneAt` gate, the stale Auto
 * send redrive (disjoint claims), and the integration lock of the rule-evaluator
 * and flow/trigger create paths against a concurrent disconnect.
 *
 * Opt-in like the other `__tests__/integration` suites: skipped unless
 * `DATABASE_URL` points at a reachable database with the conversions migrations
 * applied. The global backfill state rows are saved and restored around it.
 */

import {
  type DatabaseClient,
  db,
  eq,
  inArray,
} from "@chatbotx.io/database/client"
import {
  conversionEventRepository,
  conversionStatRepository,
  integrationMessengerRepository,
  workspaceRepository,
} from "@chatbotx.io/database/repositories"
import {
  adsConversionEventModel,
  conversionDailyStatModel,
  conversionEventModel,
  conversionHistoryBackfillModel,
  conversionStatClaimModel,
  conversionStatDirtyModel,
  metaCapiEventModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { sql } from "drizzle-orm"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import {
  realDatabaseUrl,
  seedInbox,
  seedMessengerIntegration,
  seedOwner,
  seedWorkspace,
} from "../helpers/conversion-seed"

// A real workspace update dispatches an audit record; the recorder is not registered here.
vi.mock("../../src/audit/dispatcher", () => ({ dispatchAuditRecord: vi.fn() }))
const enqueueIntegrationJob = vi.hoisted(() => vi.fn())
const enqueueSend = vi.hoisted(() => vi.fn())
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  enqueueIntegrationJob,
  integrationQueue: { getJob: vi.fn().mockResolvedValue(null) },
}))
vi.mock("../../src/meta-conversions/send-queue", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../src/meta-conversions/send-queue")
  >()),
  enqueueSend,
}))

const { redriveStalePendingAdsConversionEvents } = await import(
  "../../src/ads-conversion/pending-redrive"
)
const { insertPendingConversionEvent } = await import(
  "../../src/ads-conversion/shared"
)
const { runConversionHistoryBackfill, BACKFILL_GRACE_MS } = await import(
  "../../src/conversions/history-backfill"
)
const { runConversionHousekeeping } = await import(
  "../../src/conversions/stats-housekeeping"
)
const { rollupDirtyConversionDays, ROLLUP_CLAIM_LEASE_MS } = await import(
  "../../src/conversions/stats-rollup"
)
const { workspaceService } = await import("../../src/workspace/service")
const { metaConversionsService } = await import(
  "../../src/meta-conversions/service"
)

const databaseUrl = realDatabaseUrl()

const NOW = new Date("2026-12-04T10:00:00Z")
const DAY_MS = 86_400_000
const daysBefore = (days: number, from = new Date()) =>
  new Date(from.getTime() - days * DAY_MS)

let counter = 0
const unique = () => `${Date.now()}-${++counter}`

type Seed = {
  workspaceId: string
  inboxId: string
  integrationId: string
}

describe.skipIf(!databaseUrl)("conversions jobs (database)", () => {
  const userIds: string[] = []
  const workspaceIds: string[] = []
  let savedBackfillState: (typeof conversionHistoryBackfillModel.$inferSelect)[] =
    []

  const seed = async (timezone = "UTC", datasetId = "ds-1"): Promise<Seed> => {
    const ownerId = await seedOwner(db, `conv-jobs-${unique()}@example.test`)
    userIds.push(ownerId)
    const workspaceId = await seedWorkspace(db, {
      name: `conv-jobs-${unique()}`,
      ownerId,
      timezone,
    })
    workspaceIds.push(workspaceId)
    const inboxId = await seedInbox(db, {
      name: "conv-jobs",
      channel: "messenger",
      sourceId: `conv-jobs-${unique()}`,
      workspaceId,
    })
    const integrationId = await seedMessengerIntegration(db, {
      pageId: `page-${unique()}`,
      name: "conv-jobs",
      workspaceId,
      inboxId,
      datasetId,
      hasCapiScope: true,
    })
    return { workspaceId, inboxId, integrationId }
  }

  const historyRow = (
    s: Seed,
    over: Partial<typeof conversionEventModel.$inferInsert> & {
      occurredAt: Date
    },
  ): typeof conversionEventModel.$inferInsert => {
    const id = over.id ?? `mc_${unique()}`
    return {
      id,
      workspaceId: s.workspaceId,
      originStore: "metaCapi",
      originId: id.replace("mc_", ""),
      platform: "meta",
      destinationKey: `meta:messenger:${s.inboxId}`,
      channel: "messenger",
      event: "purchase",
      providerEventName: "Purchase",
      source: "flow",
      rawSource: "flowStep",
      status: "sent",
      recordedAt: over.occurredAt,
      ...over,
    }
  }

  beforeAll(async () => {
    savedBackfillState = await db.select().from(conversionHistoryBackfillModel)
  })

  afterAll(async () => {
    await db.delete(conversionHistoryBackfillModel)
    if (savedBackfillState.length > 0) {
      await db.insert(conversionHistoryBackfillModel).values(savedBackfillState)
    }
    for (const id of workspaceIds) {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, id))
    }
    for (const id of userIds) {
      await db.delete(userModel).where(eq(userModel.id, id))
    }
  })

  beforeEach(() => {
    enqueueIntegrationJob.mockReset().mockResolvedValue(undefined)
    enqueueSend.mockReset().mockResolvedValue(undefined)
  })

  describe("stats rollup", () => {
    const statsOf = (workspaceId: string) =>
      db
        .select()
        .from(conversionDailyStatModel)
        .where(eq(conversionDailyStatModel.workspaceId, workspaceId))

    const dirtyOf = (workspaceId: string) =>
      db
        .select()
        .from(conversionStatDirtyModel)
        .where(eq(conversionStatDirtyModel.workspaceId, workspaceId))

    test("equals the raw counts per local day in Asia/Kathmandu (+05:45)", async () => {
      const s = await seed("Asia/Kathmandu")
      // 18:14Z is 23:59 on 12-03 local; 18:15Z is 00:00 on 12-04 local.
      const at = (iso: string) => new Date(iso)
      await db.insert(conversionEventModel).values([
        historyRow(s, {
          occurredAt: at("2026-12-03T18:14:59Z"),
          value: "10",
          currency: "USD",
        }),
        historyRow(s, {
          occurredAt: at("2026-12-03T18:15:00Z"),
          value: "5",
          currency: "USD",
        }),
        historyRow(s, {
          occurredAt: at("2026-12-03T18:16:00Z"),
          value: "7",
          currency: "USD",
        }),
        historyRow(s, {
          occurredAt: at("2026-12-03T18:16:00Z"),
          status: "failed",
          rawSource: "flowStep",
        }),
        historyRow(s, {
          occurredAt: at("2026-12-03T18:17:00Z"),
          isTest: true,
        }),
      ])
      await conversionStatRepository.markDirty([
        { workspaceId: s.workspaceId, localDate: "2026-12-03" },
        { workspaceId: s.workspaceId, localDate: "2026-12-04" },
      ])

      await rollupDirtyConversionDays(() => NOW)

      const rows = await statsOf(s.workspaceId)
      const summary = (date: string, status: string) =>
        rows.find((row) => row.localDate === date && row.status === status)
      expect(summary("2026-12-03", "sent")).toMatchObject({
        count: 1,
        valueSum: "10",
        currency: "USD",
      })
      // The test send is not a conversion report; the failed one is its own row.
      expect(summary("2026-12-04", "sent")).toMatchObject({
        count: 2,
        valueSum: "12",
      })
      expect(summary("2026-12-04", "failed")).toMatchObject({ count: 1 })
      expect(await dirtyOf(s.workspaceId)).toEqual([])
    })

    test("a 25-hour DST day in America/New_York holds the events between its two midnights", async () => {
      const s = await seed("America/New_York")
      // 2026-11-01: DST ends at 06:00Z. The local day runs 04:00Z .. 05:00Z (+1 day).
      await db
        .insert(conversionEventModel)
        .values([
          historyRow(s, { occurredAt: new Date("2026-11-01T03:59:59Z") }),
          historyRow(s, { occurredAt: new Date("2026-11-01T04:00:00Z") }),
          historyRow(s, { occurredAt: new Date("2026-11-02T04:59:59Z") }),
          historyRow(s, { occurredAt: new Date("2026-11-02T05:00:00Z") }),
        ])
      await conversionStatRepository.markDirty(
        ["2026-10-31", "2026-11-01", "2026-11-02"].map((localDate) => ({
          workspaceId: s.workspaceId,
          localDate,
        })),
      )

      await rollupDirtyConversionDays(() => NOW)

      const counts = Object.fromEntries(
        (await statsOf(s.workspaceId)).map((row) => [row.localDate, row.count]),
      )
      expect(counts).toEqual({
        "2026-10-31": 1,
        "2026-11-01": 2,
        "2026-11-02": 1,
      })
    })

    test("a day recomputed twice is replaced, never added to", async () => {
      const s = await seed("UTC")
      await db
        .insert(conversionEventModel)
        .values(historyRow(s, { occurredAt: new Date("2026-12-01T12:00:00Z") }))
      const dirty = [{ workspaceId: s.workspaceId, localDate: "2026-12-01" }]

      await conversionStatRepository.markDirty(dirty)
      await rollupDirtyConversionDays(() => NOW)
      await conversionStatRepository.markDirty(dirty)
      await rollupDirtyConversionDays(() => NOW)

      expect((await statsOf(s.workspaceId)).map((row) => row.count)).toEqual([
        1,
      ])
    })

    test("a day whose recompute fails is marked dirty again and recovered by the next run", async () => {
      const s = await seed("UTC")
      await db
        .insert(conversionEventModel)
        .values(historyRow(s, { occurredAt: new Date("2026-12-01T12:00:00Z") }))
      await conversionStatRepository.markDirty([
        { workspaceId: s.workspaceId, localDate: "2026-12-01" },
      ])
      const recompute = vi
        .spyOn(conversionStatRepository, "recomputeDay")
        .mockRejectedValueOnce(new Error("lock timeout"))

      await rollupDirtyConversionDays(() => NOW)

      expect(await dirtyOf(s.workspaceId)).toHaveLength(1)
      expect(await statsOf(s.workspaceId)).toEqual([])

      recompute.mockRestore()
      await rollupDirtyConversionDays(() => NOW)
      expect(await dirtyOf(s.workspaceId)).toEqual([])
      expect((await statsOf(s.workspaceId)).map((row) => row.count)).toEqual([
        1,
      ])
    })
  })

  describe("stats rollup claims", () => {
    const claimsOf = (workspaceId: string) =>
      db
        .select()
        .from(conversionStatClaimModel)
        .where(eq(conversionStatClaimModel.workspaceId, workspaceId))
    const dirtyOf = (workspaceId: string) =>
      db
        .select()
        .from(conversionStatDirtyModel)
        .where(eq(conversionStatDirtyModel.workspaceId, workspaceId))
    const statsOf = (workspaceId: string) =>
      db
        .select()
        .from(conversionDailyStatModel)
        .where(eq(conversionDailyStatModel.workspaceId, workspaceId))
    const seedDay = async (s: Seed) => {
      await db
        .insert(conversionEventModel)
        .values(historyRow(s, { occurredAt: new Date("2026-12-01T12:00:00Z") }))
      const day = { workspaceId: s.workspaceId, localDate: "2026-12-01" }
      await conversionStatRepository.markDirty([day])
      return day
    }

    afterEach(() => {
      vi.restoreAllMocks()
    })

    test("a claim moves the marker to the claim table in one step, and releasing the claim removes it", async () => {
      const s = await seed()
      const day = await seedDay(s)

      const claimed = await conversionStatRepository.claimDirty(1000)

      const mine = claimed.filter((c) => c.workspaceId === s.workspaceId)
      expect(mine).toEqual([expect.objectContaining(day)])
      expect(await dirtyOf(s.workspaceId)).toEqual([])
      expect(await claimsOf(s.workspaceId)).toHaveLength(1)
      await conversionStatRepository.releaseClaims(mine)
      expect(await claimsOf(s.workspaceId)).toEqual([])
    })

    test("a release with the old claim does not delete the newer claim of a run that took the day over", async () => {
      const s = await seed()
      const day = await seedDay(s)
      const [oldClaim] = (
        await conversionStatRepository.claimDirty(1000)
      ).filter((c) => c.workspaceId === s.workspaceId)
      // Run A's lease expires: its claim is moved back and run B claims the day.
      await conversionStatRepository.reclaimStale({
        claimedBefore: new Date(Date.now() + 60_000),
        limit: 1000,
      })
      const [newClaim] = (
        await conversionStatRepository.claimDirty(1000)
      ).filter((c) => c.workspaceId === s.workspaceId)
      expect(newClaim?.claimedAt).not.toBe(oldClaim?.claimedAt)

      // Run A finishes late.
      await conversionStatRepository.releaseClaims(oldClaim ? [oldClaim] : [])

      expect(await claimsOf(s.workspaceId)).toEqual([
        expect.objectContaining(day),
      ])
      await conversionStatRepository.releaseClaims(newClaim ? [newClaim] : [])
      expect(await claimsOf(s.workspaceId)).toEqual([])
    })

    test("a time zone lookup that fails after the claim loses nothing: the day is dirty again and its claim is gone", async () => {
      const s = await seed()
      const day = await seedDay(s)
      vi.spyOn(workspaceRepository, "listTimezones").mockRejectedValueOnce(
        new Error("db down"),
      )

      await expect(rollupDirtyConversionDays(() => NOW)).rejects.toThrow(
        "db down",
      )

      expect(await dirtyOf(s.workspaceId)).toEqual([
        expect.objectContaining(day),
      ])
      expect(await claimsOf(s.workspaceId)).toEqual([])
    })

    test("a run that dies after the claim leaves a claim; the next run past the lease reprocesses the day, and a run inside the lease does not steal it", async () => {
      const s = await seed()
      const day = await seedDay(s)
      await conversionStatRepository.claimDirty(1000)
      // The run "dies" here: nothing recomputed, claim left behind.

      await rollupDirtyConversionDays(() => new Date())
      expect(await claimsOf(s.workspaceId)).toHaveLength(1)
      expect(await statsOf(s.workspaceId)).toEqual([])

      const summary = await rollupDirtyConversionDays(
        () => new Date(Date.now() + ROLLUP_CLAIM_LEASE_MS + 60_000),
      )

      expect(summary.reclaimed).toBeGreaterThanOrEqual(1)
      expect(await claimsOf(s.workspaceId)).toEqual([])
      expect(await dirtyOf(s.workspaceId)).toEqual([])
      expect(
        (await statsOf(s.workspaceId)).map((row) => row.localDate),
      ).toEqual([day.localDate])
    })

    test("marking days dirty again skips a deleted workspace instead of failing the whole insert", async () => {
      const s = await seed()
      const live = { workspaceId: s.workspaceId, localDate: "2026-12-01" }
      const gone = { workspaceId: "999999999999999", localDate: "2026-12-01" }

      await expect(
        conversionStatRepository.remarkDirty([gone, live]),
      ).resolves.toBeUndefined()

      expect(await dirtyOf(s.workspaceId)).toEqual([
        expect.objectContaining(live),
      ])
    })

    test("a marker the hot path writes while the day is being recomputed is not lost: the day is claimed and recomputed again", async () => {
      const s = await seed()
      const day = await seedDay(s)
      const recompute = conversionStatRepository.recomputeDay.bind(
        conversionStatRepository,
      )
      const spy = vi
        .spyOn(conversionStatRepository, "recomputeDay")
        .mockImplementation(async (input) => {
          if (spy.mock.calls.length === 1) {
            // The send path: a terminal write marks the same day (DO NOTHING).
            await conversionStatRepository.markDirty([day])
          }
          await recompute(input)
        })

      await rollupDirtyConversionDays(() => NOW)

      const mine = spy.mock.calls.filter(
        ([input]) => input.workspaceId === s.workspaceId,
      )
      expect(mine).toHaveLength(2)
      expect(await dirtyOf(s.workspaceId)).toEqual([])
      expect(await claimsOf(s.workspaceId)).toEqual([])
      expect(await statsOf(s.workspaceId)).toHaveLength(1)
    })
  })

  describe("housekeeping", () => {
    const statValues = (
      s: Seed,
      over: Partial<typeof conversionDailyStatModel.$inferInsert>,
    ): typeof conversionDailyStatModel.$inferInsert => ({
      workspaceId: s.workspaceId,
      period: "day",
      localDate: "2025-03-10",
      destinationKey: `meta:messenger:${s.inboxId}`,
      platform: "meta",
      event: "purchase",
      source: "flow",
      status: "sent",
      currency: "USD",
      count: 1,
      valueSum: "10",
      ...over,
    })

    const rowsOf = (workspaceId: string) =>
      db
        .select()
        .from(conversionDailyStatModel)
        .where(eq(conversionDailyStatModel.workspaceId, workspaceId))
        .orderBy(conversionDailyStatModel.localDate)

    test("folds days older than 13 months into one month row, adds to an existing month row, and a rerun changes nothing", async () => {
      const s = await seed()
      await db.insert(conversionDailyStatModel).values([
        statValues(s, { localDate: "2025-03-10", count: 2, valueSum: "20" }),
        statValues(s, { localDate: "2025-03-11", count: 3, valueSum: "30" }),
        statValues(s, {
          period: "month",
          localDate: "2025-03-01",
          count: 4,
          valueSum: "40",
        }),
        // Whole months only: the boundary month keeps its day rows.
        statValues(s, { localDate: "2025-11-05", count: 1 }),
      ])

      await runConversionHousekeeping(() => NOW)
      const afterFirst = await rowsOf(s.workspaceId)
      await runConversionHousekeeping(() => NOW)
      const afterSecond = await rowsOf(s.workspaceId)

      expect(
        afterFirst.map((row) => [
          row.period,
          row.localDate,
          row.count,
          Number(row.valueSum),
        ]),
      ).toEqual([
        ["month", "2025-03-01", 9, 90],
        ["day", "2025-11-05", 1, 10],
      ])
      expect(
        afterSecond.map((row) => [row.period, row.localDate, row.count]),
      ).toEqual(afterFirst.map((row) => [row.period, row.localDate, row.count]))
    })

    test("two folds of the same workspace-month running together count its days once", async () => {
      const s = await seed()
      await db
        .insert(conversionDailyStatModel)
        .values([
          statValues(s, { localDate: "2025-03-10", count: 2, valueSum: "20" }),
          statValues(s, { localDate: "2025-03-11", count: 3, valueSum: "30" }),
        ])
      const key = { workspaceId: s.workspaceId, month: "2025-03-01" }

      await Promise.all([
        conversionStatRepository.foldMonth(key),
        conversionStatRepository.foldMonth(key),
      ])

      expect(
        (await rowsOf(s.workspaceId)).map((row) => [
          row.period,
          row.count,
          Number(row.valueSum),
        ]),
      ).toEqual([["month", 5, 50]])
    })

    test("deletes rows older than 10 years and keeps the rest", async () => {
      const s = await seed()
      await db
        .insert(conversionDailyStatModel)
        .values([
          statValues(s, { period: "month", localDate: "2016-11-01" }),
          statValues(s, { period: "month", localDate: "2017-01-01" }),
          statValues(s, { period: "month", localDate: "2020-01-01" }),
        ])

      await runConversionHousekeeping(() => NOW)

      expect((await rowsOf(s.workspaceId)).map((row) => row.localDate)).toEqual(
        ["2017-01-01", "2020-01-01"],
      )
    })
  })

  describe("history backfill", () => {
    const setState = async (
      store: "metaCapi" | "adsConversion",
      over: Partial<typeof conversionHistoryBackfillModel.$inferInsert>,
    ) => {
      await db
        .insert(conversionHistoryBackfillModel)
        .values({ store, ...over })
        .onConflictDoUpdate({
          target: conversionHistoryBackfillModel.store,
          set: { cursorId: null, startedAt: null, doneAt: null, ...over },
        })
    }
    const stateOf = async (store: "metaCapi" | "adsConversion") =>
      (
        await db
          .select()
          .from(conversionHistoryBackfillModel)
          .where(eq(conversionHistoryBackfillModel.store, store))
      )[0]

    const insertMeta = async (
      s: Seed,
      over: Partial<typeof metaCapiEventModel.$inferInsert> = {},
    ) => {
      const [row] = await db
        .insert(metaCapiEventModel)
        .values({
          workspaceId: s.workspaceId,
          channel: "messenger",
          integrationId: s.integrationId,
          contactInboxId: null,
          eventName: "Purchase",
          actionSource: "physical_store",
          userData: { em: ["hashed"] },
          source: "offline",
          sourceKey: `bf-${unique()}`,
          occurredAt: daysBefore(2),
          capiStatus: "sent",
          ...over,
        })
        .returning({ id: metaCapiEventModel.id })
      return row?.id ?? ""
    }
    const insertAds = async (
      s: Seed,
      over: Partial<typeof adsConversionEventModel.$inferInsert> = {},
    ) => {
      const [row] = await db
        .insert(adsConversionEventModel)
        .values({
          workspaceId: s.workspaceId,
          channel: "messenger",
          integrationMessengerId: s.integrationId,
          source: "rule",
          eventType: "lead",
          occurredAt: daysBefore(2),
          sourceEventId: `bf-${unique()}`,
          capiStatus: "sent",
          ...over,
        })
        .returning({ id: adsConversionEventModel.id })
      return row?.id ?? ""
    }
    const historyOf = (workspaceId: string) =>
      db
        .select()
        .from(conversionEventModel)
        .where(eq(conversionEventModel.workspaceId, workspaceId))
    const startFrom = async (
      id: string,
      store: "metaCapi" | "adsConversion" = "metaCapi",
    ) => {
      // Rows of other workspaces in a shared database are not this test's.
      await setState(store, {
        cursorId: (BigInt(id) - 1n).toString(),
        startedAt: new Date(),
      })
    }

    test("copies terminal rows of both tables with their links, skips pending and older than 13 months, marks the days dirty and moves the cursor", async () => {
      const s = await seed("Asia/Kathmandu")
      const first = await insertMeta(s, {
        occurredAt: new Date("2026-12-03T23:30:00Z"),
      })
      await insertMeta(s, { capiStatus: "pending" })
      await insertMeta(s, {
        capiStatus: "sending",
        claimToken: "t",
        claimedAt: new Date(),
      })
      await insertMeta(s, { occurredAt: daysBefore(500) })
      const ads = await insertAds(s)
      await insertAds(s, { capiStatus: "pending" })
      await startFrom(first)
      await setState("adsConversion", {
        cursorId: (BigInt(ads) - 1n).toString(),
        startedAt: new Date(),
      })

      await runConversionHistoryBackfill()

      const rows = await historyOf(s.workspaceId)
      expect(rows.map((row) => row.id).sort()).toEqual(
        [`ac_${ads}`, `mc_${first}`].sort(),
      )
      expect(rows.find((row) => row.id === `mc_${first}`)).toMatchObject({
        destinationKey: `meta:messenger:${s.inboxId}`,
        status: "sent",
        matchedAs: "inStore",
      })
      const dirty = await db
        .select()
        .from(conversionStatDirtyModel)
        .where(eq(conversionStatDirtyModel.workspaceId, s.workspaceId))
      // 23:30Z on 12-03 is already 12-04 in +05:45.
      expect(dirty.map((day) => day.localDate)).toContain("2026-12-04")
      expect(
        BigInt((await stateOf("metaCapi"))?.cursorId ?? "0"),
      ).toBeGreaterThanOrEqual(BigInt(first))
    })

    test("a repeated run copies nothing twice, and a resumed run copies only rows after the cursor", async () => {
      const s = await seed()
      const first = await insertMeta(s)
      await startFrom(first)
      await runConversionHistoryBackfill()
      const once = await historyOf(s.workspaceId)

      await runConversionHistoryBackfill()
      expect(await historyOf(s.workspaceId)).toHaveLength(once.length)

      const later = await insertMeta(s)
      await runConversionHistoryBackfill()
      expect(
        (await historyOf(s.workspaceId)).map((row) => row.id).sort(),
      ).toEqual([`mc_${first}`, `mc_${later}`].sort())
    })

    test("a row a live write already recorded keeps the live row", async () => {
      const s = await seed()
      const id = await insertMeta(s)
      const live = historyRow(s, {
        id: `mc_${id}`,
        originId: id,
        occurredAt: daysBefore(2),
        attempts: 7,
      })
      const [working] = await db
        .select({ occurredAt: metaCapiEventModel.occurredAt })
        .from(metaCapiEventModel)
        .where(eq(metaCapiEventModel.id, id))
      await db
        .insert(conversionEventModel)
        .values({ ...live, occurredAt: working?.occurredAt ?? live.occurredAt })
      await startFrom(id)

      await runConversionHistoryBackfill()

      const rows = await historyOf(s.workspaceId)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ attempts: 7 })
    })

    test("doneAt waits for the grace window, then for a final pass that copies nothing", async () => {
      const s = await seed()
      const orphan = await insertMeta(s)
      // The cursor is past the row (as if the scan had run before a pre-deploy
      // pod finished it), so only the final pass can find it.
      await setState("metaCapi", { cursorId: orphan, startedAt: new Date() })
      await setState("adsConversion", {
        cursorId: null,
        startedAt: new Date(),
        doneAt: new Date(),
      })

      expect((await runConversionHistoryBackfill()).metaCapi).toBe(
        "waitingForGrace",
      )
      expect((await stateOf("metaCapi"))?.doneAt).toBeNull()
      expect(await historyOf(s.workspaceId)).toEqual([])

      await setState("metaCapi", {
        cursorId: orphan,
        startedAt: new Date(Date.now() - BACKFILL_GRACE_MS - 60_000),
      })
      expect((await runConversionHistoryBackfill()).metaCapi).toBe("finalPass")
      expect((await historyOf(s.workspaceId)).map((row) => row.id)).toEqual([
        `mc_${orphan}`,
      ])
      expect((await stateOf("metaCapi"))?.doneAt).toBeNull()

      expect((await runConversionHistoryBackfill()).metaCapi).toBe("done")
      expect((await stateOf("metaCapi"))?.doneAt).not.toBeNull()
    })

    test("rows written by live traffic while the backfill runs end up in history exactly once", async () => {
      const s = await seed()
      const rows = await Promise.all(
        Array.from({ length: 6 }, () => insertMeta(s)),
      )
      const [first, , , raced] = rows
      await startFrom(first ?? "")
      const [working] = await db
        .select({ occurredAt: metaCapiEventModel.occurredAt })
        .from(metaCapiEventModel)
        .where(eq(metaCapiEventModel.id, raced ?? ""))

      await Promise.all([
        runConversionHistoryBackfill(),
        // A live terminal write for one of the same rows, racing the copy.
        db
          .insert(conversionEventModel)
          .values(
            historyRow(s, {
              id: `mc_${raced}`,
              originId: raced ?? "",
              occurredAt: working?.occurredAt ?? new Date(),
              attempts: 3,
            }),
          )
          .onConflictDoNothing(),
      ])

      const copied = await historyOf(s.workspaceId)
      expect(copied.map((row) => row.id).sort()).toEqual(
        rows.map((id) => `mc_${id}`).sort(),
      )
    })

    test("a time zone change racing a backfill batch deadlocks nothing and marks the copied events' days under the new zone", async () => {
      const s = await seed("UTC")
      // 20:00Z on 12-03 is still 12-03 in UTC and already 12-04 in Tokyo (+9).
      const occurredAt = new Date("2026-12-03T20:00:00Z")
      const first = await insertMeta(s, { occurredAt })
      await insertMeta(s, { occurredAt })
      await startFrom(first)
      await db
        .delete(conversionStatDirtyModel)
        .where(eq(conversionStatDirtyModel.workspaceId, s.workspaceId))

      // Park the batch right after its insert: it then holds the Workspace row's
      // foreign key lock AND (taken first) the shared time zone lock, which is the
      // state the zone change must queue behind without a lock cycle.
      const realInsert = conversionEventRepository.insertBackfillBatch
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      let markInserted: () => void = () => undefined
      const inserted = new Promise<void>((resolve) => {
        markInserted = resolve
      })
      const insertSpy = vi
        .spyOn(conversionEventRepository, "insertBackfillBatch")
        .mockImplementation(async (batch, tx) => {
          const result = await realInsert.call(
            conversionEventRepository,
            batch,
            tx,
          )
          if (result.some((row) => row.workspaceId === s.workspaceId)) {
            markInserted()
            await gate
          }
          return result
        })
      try {
        const backfill = runConversionHistoryBackfill()
        const backfillOutcome = backfill.then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        )
        await inserted

        const [waitersBefore] = await db
          .select({ n: sql<number>`count(*)::int` })
          .from(sql`pg_stat_activity`)
          .where(sql`datname = current_database() AND wait_event_type = 'Lock'`)
        const zoneState = { settled: false }
        const zoneChange = workspaceService
          .update({ id: s.workspaceId, data: { timezone: "Asia/Tokyo" } })
          .then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          )
          .finally(() => {
            zoneState.settled = true
          })
        // The zone change must be queued behind the batch, not finished before it.
        const deadline = Date.now() + 10_000
        for (;;) {
          const [now] = await db
            .select({ n: sql<number>`count(*)::int` })
            .from(sql`pg_stat_activity`)
            .where(
              sql`datname = current_database() AND wait_event_type = 'Lock'`,
            )
          if (zoneState.settled || (now?.n ?? 0) > (waitersBefore?.n ?? 0)) {
            break
          }
          if (Date.now() > deadline) {
            throw new Error("the zone change never queued")
          }
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
        expect(zoneState.settled).toBe(false)
        release()
        const [backfilled, changed] = await Promise.all([
          backfillOutcome,
          zoneChange,
        ])

        // Neither side was picked as a deadlock victim (SQLSTATE 40P01).
        expect(backfilled).not.toHaveProperty("error")
        expect(changed).not.toHaveProperty("error")
        const copied = await historyOf(s.workspaceId)
        expect(copied).toHaveLength(2)
        const [workspace] = await db
          .select({ timezone: workspaceModel.timezone })
          .from(workspaceModel)
          .where(eq(workspaceModel.id, s.workspaceId))
        expect(workspace?.timezone).toBe("Asia/Tokyo")
        const dirty = (
          await db
            .select()
            .from(conversionStatDirtyModel)
            .where(eq(conversionStatDirtyModel.workspaceId, s.workspaceId))
        ).map((day) => day.localDate)
        // The batch marked 12-03 (UTC, the zone it held); the change, which ran after
        // it committed, re-marked the copied events' day under Tokyo.
        expect(dirty).toContain("2026-12-04")
      } finally {
        release()
        insertSpy.mockRestore()
      }
    })
  })

  describe("stale pending redrive", () => {
    const insertPending = async (
      s: Seed,
      over: Partial<typeof adsConversionEventModel.$inferInsert> = {},
    ) => {
      const [row] = await db
        .insert(adsConversionEventModel)
        .values({
          workspaceId: s.workspaceId,
          channel: "messenger",
          integrationMessengerId: s.integrationId,
          source: "rule",
          eventType: "lead",
          occurredAt: daysBefore(1),
          sourceEventId: `rd-${unique()}`,
          capiStatus: "pending",
          createdAt: daysBefore(1),
          updatedAt: new Date(Date.now() - 30 * 60_000),
          ...over,
        })
        .returning({ id: adsConversionEventModel.id })
      return row?.id ?? ""
    }
    const jobIds = () =>
      enqueueIntegrationJob.mock.calls.map(
        ([, options]) => options.jobId as string,
      )

    afterEach(async () => {
      await db
        .update(adsConversionEventModel)
        .set({ updatedAt: new Date() })
        .where(eq(adsConversionEventModel.capiStatus, "pending"))
    })

    test("enqueues a stale pending row once under its deterministic job id; fresh, old and finished rows are untouched; a second run claims nothing", async () => {
      const s = await seed()
      const stale = await insertPending(s)
      const fresh = await insertPending(s, { updatedAt: new Date() })
      const tooOld = await insertPending(s, { occurredAt: daysBefore(20) })
      const sent = await insertPending(s, { capiStatus: "sent" })

      await redriveStalePendingAdsConversionEvents()
      await redriveStalePendingAdsConversionEvents()

      const mine = jobIds().filter((id) =>
        [stale, fresh, tooOld, sent].some(
          (row) => id === `ads-conversion-send-${row}`,
        ),
      )
      expect(mine).toEqual([`ads-conversion-send-${stale}`])
      expect(mine.every((id) => !id.includes(":"))).toBe(true)
    })

    test("a pending row older than the 7-day window (a blocked owner's or gone integration's send returns without a terminal status) ends failed, with history and a dirty day, and is never enqueued", async () => {
      const s = await seed("Asia/Kathmandu")
      const occurredAt = daysBefore(9)
      const stuck = await insertPending(s, {
        occurredAt,
        createdAt: occurredAt,
      })

      const summary = await redriveStalePendingAdsConversionEvents()

      expect(summary.expired).toBeGreaterThanOrEqual(1)
      const [row] = await db
        .select({ capiStatus: adsConversionEventModel.capiStatus })
        .from(adsConversionEventModel)
        .where(eq(adsConversionEventModel.id, stuck))
      expect(row?.capiStatus).toBe("failed")
      const history = await db
        .select()
        .from(conversionEventModel)
        .where(eq(conversionEventModel.workspaceId, s.workspaceId))
      expect(history).toHaveLength(1)
      expect(history[0]).toMatchObject({
        id: `ac_${stuck}`,
        status: "failed",
        originStore: "adsConversion",
      })
      const dirty = await db
        .select()
        .from(conversionStatDirtyModel)
        .where(eq(conversionStatDirtyModel.workspaceId, s.workspaceId))
      expect(dirty).toHaveLength(1)
      expect(jobIds()).not.toContain(`ads-conversion-send-${stuck}`)
    })

    test("two sweepers running together enqueue every stale row exactly once", async () => {
      const s = await seed()
      const ids = await Promise.all(
        Array.from({ length: 12 }, () => insertPending(s)),
      )

      await Promise.all([
        redriveStalePendingAdsConversionEvents(),
        redriveStalePendingAdsConversionEvents(),
      ])

      const sent = jobIds().filter((id) =>
        ids.some((row) => id === `ads-conversion-send-${row}`),
      )
      expect(sent.sort()).toEqual(
        ids.map((id) => `ads-conversion-send-${id}`).sort(),
      )
    })

    test("a claim skips rows another open transaction has locked", async () => {
      const s = await seed()
      const ids = await Promise.all(
        Array.from({ length: 4 }, () => insertPending(s)),
      )
      const { adsConversionEventRepository } = await import(
        "@chatbotx.io/database/repositories"
      )
      const input = {
        staleBefore: new Date(),
        occurredAfter: daysBefore(7),
        limit: 500,
      }
      const held = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const firstClaim = db.transaction(async (tx: DatabaseClient) => {
        const claimed = await adsConversionEventRepository.claimStalePending(
          input,
          tx,
        )
        held.resolve()
        await release.promise
        return claimed
      })
      await held.promise

      const second = await adsConversionEventRepository.claimStalePending(input)
      release.resolve()
      const first = await firstClaim

      const mineFirst = first.filter((row) => ids.includes(row.id))
      const mineSecond = second.filter((row) => ids.includes(row.id))
      expect(mineFirst).toHaveLength(4)
      expect(mineSecond).toEqual([])
    })

    test("a row stored but never enqueued (a crash after the insert) is delivered by the sweep", async () => {
      const s = await seed()
      const id = await insertPending(s)

      await redriveStalePendingAdsConversionEvents()

      expect(jobIds()).toContain(`ads-conversion-send-${id}`)
      const [row] = await db
        .select({ updatedAt: adsConversionEventModel.updatedAt })
        .from(adsConversionEventModel)
        .where(eq(adsConversionEventModel.id, id))
      expect(Date.now() - (row?.updatedAt.getTime() ?? 0)).toBeLessThan(60_000)
    })
  })

  describe("the disconnect race of the create paths", () => {
    // The one writer of the marker: it takes the destination's exclusive lock.
    const disconnect = (s: Seed) =>
      integrationMessengerRepository.setCapiDisconnectedAt({
        id: s.integrationId,
        workspaceId: s.workspaceId,
        capiDisconnectedAt: new Date(),
      })

    const adsValues = (s: Seed) => ({
      workspaceId: s.workspaceId,
      channel: "messenger" as const,
      integrationMessengerId: s.integrationId,
      source: "rule" as const,
      eventType: "lead" as const,
      occurredAt: new Date(),
      sourceEventId: `lock-${unique()}`,
      capiStatus: "pending" as const,
    })
    const adsRowsOf = (s: Seed) =>
      db
        .select()
        .from(adsConversionEventModel)
        .where(eq(adsConversionEventModel.workspaceId, s.workspaceId))

    test("a rule event is refused for a destination disconnected before the insert: no row, no job", async () => {
      const s = await seed()
      await disconnect(s)
      const values = adsValues(s)

      await expect(insertPendingConversionEvent(values)).resolves.toBeNull()

      expect(await adsRowsOf(s)).toEqual([])
      expect(enqueueIntegrationJob).not.toHaveBeenCalled()
    })

    test("a disconnect waits for a rule insert in flight, and no insert survives after it", async () => {
      const s = await seed()
      const inFlight = adsValues(s)
      const inserted = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const insertTransaction = db.transaction(async (tx) => {
        await insertPendingConversionEvent(inFlight, tx)
        inserted.resolve()
        await release.promise
      })
      await inserted.promise

      let disconnected = false
      const disconnecting = disconnect(s).then(() => {
        disconnected = true
      })
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(disconnected).toBe(false)

      release.resolve()
      await Promise.all([insertTransaction, disconnecting])
      expect(disconnected).toBe(true)

      const later = adsValues(s)
      await expect(insertPendingConversionEvent(later)).resolves.toBeNull()
      expect((await adsRowsOf(s)).map((row) => row.sourceEventId)).toEqual([
        inFlight.sourceEventId,
      ])
    })

    test("a flow or trigger event is refused for a disconnected destination without failing the step, and no row survives a disconnect", async () => {
      const s = await seed()
      const input = {
        workspaceId: s.workspaceId,
        channel: "messenger" as const,
        contactInboxId: "1",
        inboxId: s.inboxId,
        sourceKey: `flow:lock:${unique()}`,
        source: "flowStep" as const,
        eventName: "LeadSubmitted" as const,
      }
      await disconnect(s)

      await expect(
        metaConversionsService.enqueueEvent(input),
      ).resolves.toBeNull()

      const rows = await db
        .select()
        .from(metaCapiEventModel)
        .where(inArray(metaCapiEventModel.integrationId, [s.integrationId]))
      expect(rows).toEqual([])
      expect(enqueueSend).not.toHaveBeenCalled()
    })
  })
})
