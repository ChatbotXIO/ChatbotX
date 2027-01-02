// @vitest-environment node

/**
 * What a report reads from the stored daily insights, against a real
 * TimescaleDB: per-ad and per-day sums of one account's ad rows over the
 * account-local days of a range, NULL kept as unknown, no other level, account,
 * workspace or metric set mixed in, and the read state (account, covered
 * interval, schedule) of several accounts in three statements. Rolled-back
 * transactions. Skipped unless `DATABASE_URL` points at a database with the
 * `AdvertisingInsight*` tables.
 */

import { describe, expect, test } from "vitest"
import { db, eq } from "../../src/client"
import { ADVERTISING_INSIGHT_METRIC_SET_VERSION } from "../../src/partials"
import {
  advertisingInsightReadRepository,
  advertisingInventoryRepository,
} from "../../src/repositories/advertising-inventory"
// biome-ignore lint/performance/noNamespaceImport: the seeds insert into several tables
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

type Tx = Parameters<Parameters<typeof withRolledBackTransaction>[1]>[0]

const READ_AT = new Date("2026-12-10T10:00:00Z")

/** One stored row: the day's local date and the UTC instant its local day starts. */
const dayRow = (input: {
  workspaceId: string
  accountId: string
  entityKey: string
  localDate: string
  bucketStart: string
  timezone?: string
  entityLevel?: "ad" | "adSet"
  metricSetVersion?: number
  spend?: string | null
  impressions?: number | null
  clicksAll?: number | null
  leads?: string | null
  reach?: number | null
}) => ({
  workspaceId: input.workspaceId,
  network: "meta" as const,
  advertisingAccountId: input.accountId,
  entityLevel: input.entityLevel ?? "ad",
  entityKey: input.entityKey,
  bucketStart: new Date(input.bucketStart),
  providerLocalDate: input.localDate,
  accountTimezone: input.timezone ?? "UTC",
  currency: "USD",
  metricSetVersion:
    input.metricSetVersion ?? ADVERTISING_INSIGHT_METRIC_SET_VERSION,
  dataAsOf: READ_AT,
  spend: input.spend === undefined ? "1.500000000" : input.spend,
  impressions: input.impressions === undefined ? 10 : input.impressions,
  clicksAll: input.clicksAll ?? null,
  leads: input.leads ?? null,
  reach: input.reach ?? null,
})

describe.skipIf(!realDatabaseUrl())(
  "advertising insight read repository",
  () => {
    const run = (
      fn: (input: {
        tx: Tx
        workspaceId: string
        accountId: string
        otherAccountId: string
      }) => Promise<void>,
    ) =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId } = await seedOwnerWorkspace(tx, {
          prefix: "ads-insight-read",
          suffix: String(Date.now()),
        })
        const seen = await advertisingInventoryRepository.upsertSeenAccounts(
          {
            credentialId: "cred-1",
            workspaceId,
            network: "meta",
            generation: 1,
            now: READ_AT,
            accounts: ["act_1", "act_2"].map((accountKey) => ({
              accountKey,
              name: accountKey,
              currency: "USD",
              timezone: "UTC",
              status: "active" as const,
              providerStatus: "1",
              lifecycle: "active" as const,
            })),
          },
          tx,
        )
        const accountId = seen.find((row) => row.accountKey === "act_1")?.id
        const otherAccountId = seen.find(
          (row) => row.accountKey === "act_2",
        )?.id
        await fn({
          tx,
          workspaceId,
          accountId: accountId as string,
          otherAccountId: otherAccountId as string,
        })
      })

    const range = (input: {
      workspaceId: string
      accountId: string
      from: string
      to: string
      fromAt: string
      toAt: string
    }) => ({
      workspaceId: input.workspaceId,
      advertisingAccountId: input.accountId,
      fromAt: new Date(input.fromAt),
      toAt: new Date(input.toAt),
      fromDate: input.from,
      toDate: input.to,
    })

    test("sums each ad's days of the range, keeps NULL as unknown and leaves out every other level, account, version and day", async () => {
      await run(async ({ tx, workspaceId, accountId, otherAccountId }) => {
        const base = { workspaceId, accountId }
        await tx.insert(schema.advertisingInsightDailyModel).values([
          dayRow({
            ...base,
            entityKey: "1",
            localDate: "2026-12-01",
            bucketStart: "2026-12-01T00:00:00Z",
            spend: "10.25",
            impressions: 100,
            leads: "2",
          }),
          dayRow({
            ...base,
            entityKey: "1",
            localDate: "2026-12-02",
            bucketStart: "2026-12-02T00:00:00Z",
            spend: "4.75",
            impressions: 50,
            leads: "1",
          }),
          // One ad that reported no spend on any day: the sum is unknown, not 0.
          dayRow({
            ...base,
            entityKey: "2",
            localDate: "2026-12-01",
            bucketStart: "2026-12-01T00:00:00Z",
            spend: null,
            impressions: 7,
          }),
          // Outside the range: the day before and the day after.
          dayRow({
            ...base,
            entityKey: "1",
            localDate: "2026-11-30",
            bucketStart: "2026-11-30T00:00:00Z",
            spend: "100",
          }),
          dayRow({
            ...base,
            entityKey: "1",
            localDate: "2026-12-03",
            bucketStart: "2026-12-03T00:00:00Z",
            spend: "100",
          }),
          // The ad set level, an old metric set and another account never add in.
          dayRow({
            ...base,
            entityKey: "1",
            localDate: "2026-12-01",
            bucketStart: "2026-12-01T00:00:00Z",
            entityLevel: "adSet",
            spend: "100",
          }),
          dayRow({
            ...base,
            entityKey: "3",
            localDate: "2026-12-01",
            bucketStart: "2026-12-01T00:00:00Z",
            metricSetVersion: ADVERTISING_INSIGHT_METRIC_SET_VERSION + 1,
            spend: "100",
          }),
          dayRow({
            workspaceId,
            accountId: otherAccountId,
            entityKey: "1",
            localDate: "2026-12-01",
            bucketStart: "2026-12-01T00:00:00Z",
            spend: "100",
          }),
        ])

        const rows = await advertisingInsightReadRepository.sumDailyByEntity(
          range({
            workspaceId,
            accountId,
            from: "2026-12-01",
            to: "2026-12-02",
            fromAt: "2026-12-01T00:00:00Z",
            toAt: "2026-12-03T00:00:00Z",
          }),
          tx,
        )

        const byAd = new Map(rows.map((row) => [row.entityKey, row]))
        expect(byAd.size).toBe(2)
        expect(byAd.get("1")).toMatchObject({
          spend: "15.000000000",
          impressions: "150",
          leads: "3.000000000",
          purchases: null,
        })
        expect(byAd.get("2")).toMatchObject({ spend: null, impressions: "7" })
      })
    })

    test("sums two windows of clicks and impressions per ad and counts the days that lack either, for the asked ads only", async () => {
      await run(async ({ tx, workspaceId, accountId, otherAccountId }) => {
        const base = { workspaceId, accountId }
        const day = (
          entityKey: string,
          date: string,
          clicksAll: number | null,
          impressions: number | null,
        ) =>
          dayRow({
            ...base,
            entityKey,
            localDate: date,
            bucketStart: `${date}T00:00:00Z`,
            clicksAll,
            impressions,
          })
        await tx.insert(schema.advertisingInsightDailyModel).values([
          // Ad 1: two days of the earlier window, two of the last.
          day("1", "2026-12-01", 10, 1000),
          day("1", "2026-12-02", 20, 1000),
          day("1", "2026-12-08", 1, 500),
          day("1", "2026-12-09", 2, 500),
          // Ad 2: a last-window day with no clicks value (unknown, not 0) and a genuine zero.
          day("2", "2026-12-08", null, 400),
          day("2", "2026-12-09", 0, 400),
          day("2", "2026-12-02", 0, 300),
          // Ad 3 is not asked for; another account's ad 1 and a day out of both windows never add in.
          day("3", "2026-12-08", 99, 99),
          day("1", "2026-11-30", 99, 99),
          dayRow({
            workspaceId,
            accountId: otherAccountId,
            entityKey: "1",
            localDate: "2026-12-08",
            bucketStart: "2026-12-08T00:00:00Z",
            clicksAll: 99,
            impressions: 99,
          }),
        ])

        const rows = await advertisingInsightReadRepository.sumDailyCtrWindows(
          {
            ...range({
              workspaceId,
              accountId,
              from: "2026-12-01",
              to: "2026-12-09",
              fromAt: "2026-12-01T00:00:00Z",
              toAt: "2026-12-10T00:00:00Z",
            }),
            entityKeys: ["1", "2", "4"],
            lastFromDate: "2026-12-08",
          },
          tx,
        )

        const byAd = new Map(rows.map((row) => [row.entityKey, row]))
        expect([...byAd.keys()].sort()).toEqual(["1", "2"])
        expect(byAd.get("1")).toEqual({
          entityKey: "1",
          lastClicks: "3",
          lastImpressions: "1000",
          lastMissing: 0,
          previousClicks: "30",
          previousImpressions: "2000",
          previousMissing: 0,
        })
        expect(byAd.get("2")).toMatchObject({
          lastClicks: "0",
          lastImpressions: "800",
          lastMissing: 1,
          previousClicks: "0",
          previousMissing: 0,
        })
      })
    })

    test("no ads asked for reads nothing", async () => {
      await run(async ({ tx, workspaceId, accountId }) => {
        const rows = await advertisingInsightReadRepository.sumDailyCtrWindows(
          {
            ...range({
              workspaceId,
              accountId,
              from: "2026-12-01",
              to: "2026-12-09",
              fromAt: "2026-12-01T00:00:00Z",
              toAt: "2026-12-10T00:00:00Z",
            }),
            entityKeys: [],
            lastFromDate: "2026-12-08",
          },
          tx,
        )

        expect(rows).toEqual([])
      })
    })

    test("a day is the account's local day: the 25-hour day the clocks go back is one day, cut by its UTC instants and its local date", async () => {
      await run(async ({ tx, workspaceId, accountId }) => {
        const base = { workspaceId, accountId, timezone: "America/New_York" }
        await tx.insert(schema.advertisingInsightDailyModel).values([
          dayRow({
            ...base,
            entityKey: "1",
            localDate: "2026-10-31",
            bucketStart: "2026-10-31T04:00:00Z",
            spend: "1",
          }),
          dayRow({
            ...base,
            entityKey: "1",
            localDate: "2026-11-01",
            bucketStart: "2026-11-01T04:00:00Z",
            spend: "2",
          }),
          dayRow({
            ...base,
            entityKey: "1",
            localDate: "2026-11-02",
            bucketStart: "2026-11-02T05:00:00Z",
            spend: "4",
          }),
        ])

        const rows = await advertisingInsightReadRepository.sumDailyByEntity(
          range({
            workspaceId,
            accountId,
            from: "2026-11-01",
            to: "2026-11-01",
            fromAt: "2026-11-01T04:00:00Z",
            toAt: "2026-11-02T05:00:00Z",
          }),
          tx,
        )

        expect(rows).toHaveLength(1)
        expect(rows[0]?.spend).toBe("2.000000000")
      })
    })

    test("spend per local day, summed over the account's ads", async () => {
      await run(async ({ tx, workspaceId, accountId }) => {
        const base = { workspaceId, accountId }
        await tx.insert(schema.advertisingInsightDailyModel).values([
          dayRow({
            ...base,
            entityKey: "1",
            localDate: "2026-12-01",
            bucketStart: "2026-12-01T00:00:00Z",
            spend: "10",
          }),
          dayRow({
            ...base,
            entityKey: "2",
            localDate: "2026-12-01",
            bucketStart: "2026-12-01T00:00:00Z",
            spend: "2.5",
          }),
          dayRow({
            ...base,
            entityKey: "1",
            localDate: "2026-12-03",
            bucketStart: "2026-12-03T00:00:00Z",
            spend: "1",
          }),
          dayRow({
            ...base,
            entityKey: "1",
            localDate: "2026-12-04",
            bucketStart: "2026-12-04T00:00:00Z",
            spend: "9",
          }),
        ])

        const days = await advertisingInsightReadRepository.sumDailySpendByDay(
          range({
            workspaceId,
            accountId,
            from: "2026-12-01",
            to: "2026-12-03",
            fromAt: "2026-12-01T00:00:00Z",
            toAt: "2026-12-04T00:00:00Z",
          }),
          tx,
        )

        expect(
          Object.fromEntries(days.map((day) => [day.localDate, day.spend])),
        ).toEqual({
          "2026-12-01": "12.500000000",
          "2026-12-03": "1.000000000",
        })
      })
    })

    test("another workspace's rows are never summed, even with the same account id", async () => {
      await run(async ({ tx, workspaceId, accountId }) => {
        await tx.insert(schema.advertisingInsightDailyModel).values([
          dayRow({
            workspaceId,
            accountId,
            entityKey: "1",
            localDate: "2026-12-01",
            bucketStart: "2026-12-01T00:00:00Z",
            spend: "10",
          }),
        ])

        const rows = await advertisingInsightReadRepository.sumDailyByEntity(
          range({
            workspaceId: "999999999",
            accountId,
            from: "2026-12-01",
            to: "2026-12-01",
            fromAt: "2026-12-01T00:00:00Z",
            toAt: "2026-12-02T00:00:00Z",
          }),
          tx,
        )

        expect(rows).toEqual([])
      })
    })

    test("the read state of several accounts: active, covered interval of the current metric set and daily schedule", async () => {
      await run(async ({ tx, workspaceId, accountId, otherAccountId }) => {
        await tx.insert(schema.advertisingInsightCoverageModel).values([
          {
            workspaceId,
            advertisingAccountId: accountId,
            grain: "daily",
            entityLevel: "ad",
            metricSetVersion: ADVERTISING_INSIGHT_METRIC_SET_VERSION,
            accountTimezone: "UTC",
            coveredFromAt: new Date("2026-11-01T00:00:00Z"),
            coveredToAt: new Date("2026-12-10T00:00:00Z"),
            dataAsOf: READ_AT,
            lastCorrectionAt: new Date("2026-12-10T03:00:00Z"),
          },
          // An old metric set and the hourly grain are not the daily claim.
          {
            workspaceId,
            advertisingAccountId: accountId,
            grain: "daily",
            entityLevel: "ad",
            metricSetVersion: ADVERTISING_INSIGHT_METRIC_SET_VERSION + 1,
            accountTimezone: "UTC",
            coveredFromAt: new Date("2020-01-01T00:00:00Z"),
            coveredToAt: new Date("2020-02-01T00:00:00Z"),
            dataAsOf: READ_AT,
          },
          {
            workspaceId,
            advertisingAccountId: accountId,
            grain: "hourly",
            entityLevel: "ad",
            metricSetVersion: ADVERTISING_INSIGHT_METRIC_SET_VERSION,
            accountTimezone: "UTC",
            coveredFromAt: new Date("2020-01-01T00:00:00Z"),
            coveredToAt: new Date("2020-02-01T00:00:00Z"),
            dataAsOf: READ_AT,
          },
        ])
        await advertisingInventoryRepository.ensureSyncStates(
          {
            workspaceId,
            kind: "insightsDaily",
            states: [
              {
                advertisingAccountId: accountId,
                cadenceMinutes: 30,
                nextSyncAt: READ_AT,
              },
            ],
          },
          tx,
        )

        const states =
          await advertisingInsightReadRepository.findDailyAdReadStates(
            {
              workspaceId,
              network: "meta",
              accountKeys: ["act_1", "act_2", "act_unknown"],
            },
            tx,
          )

        expect([...states.keys()].sort()).toEqual(["act_1", "act_2"])
        expect(states.get("act_1")).toMatchObject({
          account: { id: accountId, timezone: "UTC", isActive: true },
          coverage: {
            coveredFromAt: new Date("2026-11-01T00:00:00Z"),
            coveredToAt: new Date("2026-12-10T00:00:00Z"),
            accountTimezone: "UTC",
            lastCorrectionAt: new Date("2026-12-10T03:00:00Z"),
          },
          cadenceMinutes: 30,
        })
        expect(states.get("act_2")).toMatchObject({
          account: { id: otherAccountId },
          coverage: null,
          cadenceMinutes: null,
        })
      })
    })

    test("a lost or removed account is not active", async () => {
      await run(async ({ tx, workspaceId, accountId }) => {
        await tx
          .update(schema.advertisingAccountModel)
          .set({ lifecycle: "accessLost" })
          .where(eq(schema.advertisingAccountModel.id, accountId))

        const states =
          await advertisingInsightReadRepository.findDailyAdReadStates(
            { workspaceId, network: "meta", accountKeys: ["act_1"] },
            tx,
          )

        expect(states.get("act_1")?.account.isActive).toBe(false)
      })
    })
  },
)
