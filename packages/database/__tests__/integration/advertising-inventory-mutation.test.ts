// @vitest-environment node

/**
 * The fence between the scheduled inventory passes and the targeted mutation-result
 * writer (Stage 3 PR 1) against a real PostgreSQL: an older pass cannot overwrite a
 * newer write, an older write cannot overwrite newer sync data, unread fields stay,
 * unknown stays NULL. Every case runs in a rolled-back transaction. Skipped unless
 * `DATABASE_URL` points at a database with the `Advertising*` tables.
 */

import { and, eq } from "drizzle-orm"
import { describe, expect, test } from "vitest"
import { db } from "../../src/client"
import {
  advertisingInventoryRepository,
  advertisingMutationRepository,
  advertisingSyncRepository,
  type InventoryAdRow,
  type InventoryAdSetRow,
  type InventoryCampaignRow,
  type InventoryUnreadFields,
  TOMBSTONE_MIN_GAP_MS,
} from "../../src/repositories/advertising-inventory"
// biome-ignore lint/performance/noNamespaceImport: the seeds read several tables
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const at = (seconds: number) =>
  new Date(Date.parse("2026-12-01T10:00:00Z") + seconds * 1000)
const NOTHING_UNREAD: InventoryUnreadFields = { campaign: [], adSet: [] }

const campaign = (
  over: Partial<InventoryCampaignRow> = {},
): InventoryCampaignRow => ({
  key: "c1",
  name: "synced name",
  configuredStatus: "ACTIVE",
  effectiveStatus: "ACTIVE",
  status: "active",
  providerStatus: "ACTIVE",
  statusReasons: [],
  reviewStatus: null,
  dailyBudget: "10.000000000",
  lifetimeBudget: null,
  spendCap: null,
  budgetCurrency: "USD",
  startAt: null,
  endAt: null,
  objective: null,
  bidStrategy: null,
  budgetKey: null,
  isBudgetShared: null,
  budgetReferenceCount: null,
  ...over,
})
const adSet = (over: Partial<InventoryAdSetRow> = {}): InventoryAdSetRow => ({
  ...campaign(),
  key: "s1",
  campaignKey: "c1",
  bidAmount: null,
  ...over,
})
const ad = (over: Partial<InventoryAdRow> = {}): InventoryAdRow => ({
  ...campaign(),
  key: "a1",
  campaignKey: "c1",
  adSetKey: "s1",
  creativeKey: null,
  aliasKeys: [],
  ...over,
})

type Tx = Parameters<Parameters<typeof withRolledBackTransaction>[1]>[0]

describe.skipIf(!realDatabaseUrl())(
  "advertising inventory mutation fence",
  () => {
    const run = (
      fn: (input: {
        tx: Tx
        workspaceId: string
        accountId: string
        /** One scheduled pass: claims the run, applies it, settles it. `observedAt` is when it began reading. */
        pass: (input: {
          observedAt: Date
          isComplete?: boolean
          unreadFields?: InventoryUnreadFields
          campaigns?: InventoryCampaignRow[]
          adSets?: InventoryAdSetRow[]
          ads?: InventoryAdRow[]
        }) => Promise<void>
        row: () => Promise<typeof schema.advertisingCampaignModel.$inferSelect>
        adSetRow: () => Promise<
          typeof schema.advertisingAdSetModel.$inferSelect
        >
        adRow: () => Promise<typeof schema.advertisingAdModel.$inferSelect>
      }) => Promise<void>,
    ) =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId } = await seedOwnerWorkspace(tx, {
          prefix: "ads-mutation",
          suffix: String(Date.now()),
        })
        const [stored] =
          await advertisingInventoryRepository.upsertSeenAccounts(
            {
              credentialId: "cred-1",
              workspaceId,
              network: "meta",
              generation: 1,
              now: at(0),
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
        await advertisingInventoryRepository.ensureSyncStates(
          {
            workspaceId,
            states: [
              {
                advertisingAccountId: accountId,
                cadenceMinutes: 60,
                nextSyncAt: at(0),
              },
            ],
          },
          tx,
        )
        let passCount = 0
        const pass: Parameters<typeof fn>[0]["pass"] = async (input) => {
          // Each pass is applied well after its read began, as in production.
          passCount += 1
          const now =
            input.now ?? new Date(at(1_000_000).getTime() + passCount * 60_000)
          await tx
            .update(schema.advertisingSyncStateModel)
            .set({
              status: "idle",
              nextSyncAt: now,
              claimToken: null,
              queueToken: null,
            })
            .where(
              eq(
                schema.advertisingSyncStateModel.advertisingAccountId,
                accountId,
              ),
            )
          const queued = await advertisingSyncRepository.queueDue(
            {
              batchSize: 500,
              now,
              queuedUntil: new Date(now.getTime() + 600_000),
              stalledBefore: new Date(now.getTime() - 900_000),
            },
            tx,
          )
          const queueToken = queued.find(
            (queuedRow) => queuedRow.advertisingAccountId === accountId,
          )?.queueToken as string
          const claimToken = `token-${passCount}`
          const claimed = await advertisingSyncRepository.claimRun(
            { advertisingAccountId: accountId, queueToken, claimToken, now },
            tx,
          )
          const claim = {
            workspaceId,
            advertisingAccountId: accountId,
            claimToken,
            generation: claimed?.generation ?? 0,
            now,
          }
          const result = await advertisingSyncRepository.applyInventoryPass(
            {
              ...claim,
              observedAt: input.observedAt,
              unreadFields: input.unreadFields ?? NOTHING_UNREAD,
              isComplete: input.isComplete ?? true,
              campaigns: input.campaigns ?? [campaign()],
              adSets: input.adSets ?? [adSet()],
              ads: input.ads ?? [ad()],
            },
            tx,
          )
          expect(result.applied).toBe(true)
          await advertisingSyncRepository.settleRun(
            {
              ...claim,
              outcome: {
                kind: "success",
                objectCount: 0,
                nextSyncAt: null,
                cadenceMinutes: 60,
              },
              lostAccessCategory: null,
              jobSettlement: null,
            },
            tx,
          )
        }
        const selectOne = async <
          Table extends
            | typeof schema.advertisingCampaignModel
            | typeof schema.advertisingAdSetModel
            | typeof schema.advertisingAdModel,
        >(
          table: Table,
        ) => {
          const [row] = await tx
            .select()
            .from(table as typeof schema.advertisingCampaignModel)
            .where(
              and(
                eq(table.advertisingAccountId, accountId),
                eq(table.workspaceId, workspaceId),
              ),
            )
          return row as never
        }
        await fn({
          tx,
          workspaceId,
          accountId,
          pass,
          row: () => selectOne(schema.advertisingCampaignModel),
          adSetRow: () => selectOne(schema.advertisingAdSetModel),
          adRow: () => selectOne(schema.advertisingAdModel),
        })
      })

    const write = (
      tx: Tx,
      workspaceId: string,
      accountId: string,
      input: {
        observedAt: Date
        fields: Parameters<
          typeof advertisingMutationRepository.applyMutationResult<"campaign">
        >[0]["fields"]
      },
    ) =>
      advertisingMutationRepository.applyMutationResult(
        {
          workspaceId,
          advertisingAccountId: accountId,
          level: "campaign",
          key: "c1",
          ...input,
        },
        tx,
      )

    test("a stored write is kept by a pass that began reading before it, and that pass still marks the row seen", () =>
      run(async ({ tx, workspaceId, accountId, pass, row }) => {
        await pass({ observedAt: at(10) })
        const stored = await write(tx, workspaceId, accountId, {
          observedAt: at(100),
          fields: { name: "renamed", dailyBudget: "25.000000000" },
        })
        expect(stored).toBe(true)

        // The pass began reading at 50, before the write was read back at 100, and is applied later.
        await pass({ observedAt: at(50) })
        const after = await row()
        expect(after.name).toBe("renamed")
        expect(after.dailyBudget).toBe("25.000000000")
        expect(after.observedAt).toEqual(at(100))
        expect(after.lastSeenGeneration).toBe(2)
        expect(after.tombstonedAt).toBeNull()
      }))

    test("a pass that began reading after the write takes the network's value", () =>
      run(async ({ tx, workspaceId, accountId, pass, row }) => {
        await pass({ observedAt: at(10) })
        await write(tx, workspaceId, accountId, {
          observedAt: at(100),
          fields: { name: "renamed" },
        })
        await pass({
          observedAt: at(200),
          campaigns: [campaign({ name: "changed on the network" })],
        })
        const after = await row()
        expect(after.name).toBe("changed on the network")
        expect(after.observedAt).toEqual(at(200))
      }))

    test("a write observed before the row's newer sync data stores nothing; the same instant is accepted", () =>
      run(async ({ tx, workspaceId, accountId, pass, row }) => {
        await pass({ observedAt: at(300) })
        expect(
          await write(tx, workspaceId, accountId, {
            observedAt: at(299),
            fields: { name: "stale write" },
          }),
        ).toBe(false)
        expect((await row()).name).toBe("synced name")
        expect(
          await write(tx, workspaceId, accountId, {
            observedAt: at(300),
            fields: { name: "same instant" },
          }),
        ).toBe(true)
        expect((await row()).name).toBe("same instant")
      }))

    test("a write observed before an earlier write stores nothing", () =>
      run(async ({ tx, workspaceId, accountId, pass, row }) => {
        await pass({ observedAt: at(10) })
        await write(tx, workspaceId, accountId, {
          observedAt: at(100),
          fields: { name: "second" },
        })
        expect(
          await write(tx, workspaceId, accountId, {
            observedAt: at(90),
            fields: { name: "first, arrives late" },
          }),
        ).toBe(false)
        expect((await row()).name).toBe("second")
      }))

    test("only the given fields change: a missing key is untouched, null is an observed empty value", () =>
      run(async ({ tx, workspaceId, accountId, pass, row }) => {
        await pass({
          observedAt: at(10),
          campaigns: [
            campaign({
              spendCap: "500.000000000",
              endAt: at(5000),
              bidStrategy: "COST_CAP",
            }),
          ],
        })
        await write(tx, workspaceId, accountId, {
          observedAt: at(100),
          fields: { spendCap: null, status: "paused" },
        })
        const after = await row()
        expect(after.spendCap).toBeNull()
        expect(after.status).toBe("paused")
        expect(after.endAt).toEqual(at(5000))
        expect(after.bidStrategy).toBe("COST_CAP")
        expect(after.name).toBe("synced name")
        expect(after.dailyBudget).toBe("10.000000000")
      }))

    test("a pass leaves the fields its reader does not read as stored, and writes the ones it reads", () =>
      run(async ({ tx, workspaceId, accountId, pass, row }) => {
        await pass({ observedAt: at(10) })
        await write(tx, workspaceId, accountId, {
          observedAt: at(100),
          fields: { startAt: at(7000), spendCap: "9.000000000" },
        })
        await pass({
          observedAt: at(200),
          unreadFields: { campaign: ["startAt"], adSet: [] },
          campaigns: [campaign()],
        })
        const after = await row()
        expect(after.startAt).toEqual(at(7000))
        // spendCap IS read by this pass: the network says no cap.
        expect(after.spendCap).toBeNull()
      }))

    test("a pass that began before the write cannot tombstone the object it did not list, nor its ad set and campaign", () =>
      run(
        async ({ tx, workspaceId, accountId, pass, row, adSetRow, adRow }) => {
          await pass({ observedAt: at(10) })
          await advertisingMutationRepository.applyMutationResult(
            {
              workspaceId,
              advertisingAccountId: accountId,
              level: "ad",
              key: "a1",
              observedAt: at(100),
              fields: { status: "paused" },
            },
            tx,
          )
          // Two complete passes a day apart that began reading at 50 (before the write) and list nothing.
          const empty = { campaigns: [], adSets: [], ads: [] }
          await pass({ observedAt: at(50), now: at(2_000_000), ...empty })
          await pass({
            observedAt: at(51),
            now: new Date(
              at(2_000_000).getTime() + TOMBSTONE_MIN_GAP_MS + 1000,
            ),
            ...empty,
          })
          expect((await adRow()).tombstonedAt).toBeNull()
          expect((await adRow()).status).toBe("paused")
          // The ad's ad set and campaign stay with it: a tombstoned parent never keeps a live child.
          expect((await adSetRow()).tombstonedAt).toBeNull()
          expect((await row()).tombstonedAt).toBeNull()
        },
      ))

    test("two complete passes that miss an object tombstone it, and a result read before the second one cannot bring it back", () =>
      run(async ({ tx, workspaceId, accountId, pass, row }) => {
        await pass({ observedAt: at(10) })
        const empty = { campaigns: [], adSets: [], ads: [] }
        await pass({ observedAt: at(200), now: at(2_000_000), ...empty })
        await pass({
          observedAt: at(300),
          now: new Date(at(2_000_000).getTime() + TOMBSTONE_MIN_GAP_MS + 1000),
          ...empty,
        })
        expect((await row()).tombstonedAt).not.toBeNull()
        expect((await row()).status).toBe("unlisted")

        // Read back at 250, before the pass that found it gone (300), arrives late.
        expect(
          await write(tx, workspaceId, accountId, {
            observedAt: at(250),
            fields: { status: "active" },
          }),
        ).toBe(false)
        expect((await row()).tombstonedAt).not.toBeNull()

        // A result read after that pass brings it back.
        expect(
          await write(tx, workspaceId, accountId, {
            observedAt: at(400),
            fields: { status: "active" },
          }),
        ).toBe(true)
        const revived = await row()
        expect(revived.tombstonedAt).toBeNull()
        expect(revived.firstMissedAt).toBeNull()
      }))

    test("a row never fenced compares with its lastSeenAt: an older write is refused, a newer one stored", () =>
      run(async ({ tx, workspaceId, accountId, pass, row }) => {
        await pass({ observedAt: at(10) })
        const { lastSeenAt } = await row()
        await tx
          .update(schema.advertisingCampaignModel)
          .set({ observedAt: null })
          .where(
            eq(schema.advertisingCampaignModel.advertisingAccountId, accountId),
          )
        const seenAt = lastSeenAt as Date
        expect(
          await write(tx, workspaceId, accountId, {
            observedAt: new Date(seenAt.getTime() - 1),
            fields: { name: "too old" },
          }),
        ).toBe(false)
        expect(
          await write(tx, workspaceId, accountId, {
            observedAt: new Date(seenAt.getTime() + 1),
            fields: { name: "newer" },
          }),
        ).toBe(true)
      }))

    test("a time in the future is cut to now, so it cannot freeze later passes", () =>
      run(async ({ tx, workspaceId, accountId, pass, row }) => {
        await pass({ observedAt: at(10) })
        const dayAhead = new Date(Date.now() + 86_400_000)
        await write(tx, workspaceId, accountId, {
          observedAt: dayAhead,
          fields: { name: "from a fast clock" },
        })
        expect((await row()).observedAt?.getTime()).toBeLessThan(
          dayAhead.getTime() - 3_600_000,
        )
      }))

    test("ad set bid amount and ad status are stored by level; an unknown key or another account stores nothing", () =>
      run(async ({ tx, workspaceId, accountId, pass, adSetRow, adRow }) => {
        await pass({ observedAt: at(10) })
        expect(
          await advertisingMutationRepository.applyMutationResult(
            {
              workspaceId,
              advertisingAccountId: accountId,
              level: "adSet",
              key: "s1",
              observedAt: at(100),
              fields: { bidAmount: "2.500000000", bidStrategy: "COST_CAP" },
            },
            tx,
          ),
        ).toBe(true)
        expect(
          await advertisingMutationRepository.applyMutationResult(
            {
              workspaceId,
              advertisingAccountId: accountId,
              level: "ad",
              key: "a1",
              observedAt: at(100),
              fields: { status: "paused", reviewStatus: "DISAPPROVED" },
            },
            tx,
          ),
        ).toBe(true)
        const storedAdSet = await adSetRow()
        expect(storedAdSet.bidAmount).toBe("2.500000000")
        expect(storedAdSet.bidStrategy).toBe("COST_CAP")
        const storedAd = await adRow()
        expect(storedAd.status).toBe("paused")
        expect(storedAd.reviewStatus).toBe("DISAPPROVED")

        expect(
          await advertisingMutationRepository.applyMutationResult(
            {
              workspaceId,
              advertisingAccountId: accountId,
              level: "campaign",
              key: "no-such-campaign",
              observedAt: at(100),
              fields: { name: "x" },
            },
            tx,
          ),
        ).toBe(false)
        expect(
          await advertisingMutationRepository.applyMutationResult(
            {
              workspaceId,
              advertisingAccountId: "999999999999",
              level: "campaign",
              key: "c1",
              observedAt: at(200),
              fields: { name: "x" },
            },
            tx,
          ),
        ).toBe(false)
      }))

    test("a pass keeps the status evidence with the status a newer write holds", () =>
      run(async ({ tx, workspaceId, accountId, pass, row }) => {
        await pass({
          observedAt: at(10),
          campaigns: [
            campaign({
              status: "rejected",
              reviewStatus: "DISAPPROVED",
              statusReasons: ["adReview:1"],
            }),
          ],
        })
        await write(tx, workspaceId, accountId, {
          observedAt: at(100),
          fields: { status: "active", reviewStatus: null, statusReasons: [] },
        })
        await pass({
          observedAt: at(50),
          campaigns: [
            campaign({
              status: "rejected",
              reviewStatus: "DISAPPROVED",
              statusReasons: ["adReview:1"],
            }),
          ],
        })
        const after = await row()
        expect(after.status).toBe("active")
        expect(after.reviewStatus).toBeNull()
        expect(after.statusReasons).toEqual([])
      }))
  },
)
