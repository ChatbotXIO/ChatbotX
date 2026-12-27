// @vitest-environment node

/**
 * The Google `change_status` accelerator's state against a real PostgreSQL:
 * seeding from a clean inventory pass, the scanner's queue (fresh token for a
 * due row, the SAME token for a lost queued job), the claim fence, and the one
 * write that must never overwrite a full pass: refused while the inventory pass
 * runs or after its generation moved. Rolled-back transactions.
 * Skipped unless `DATABASE_URL` points at a database with the `Advertising*` tables.
 */

import { and, eq } from "drizzle-orm"
import { describe, expect, test } from "vitest"
import { db } from "../../src/client"
import {
  advertisingChangeFeedRepository,
  advertisingInventoryRepository,
  advertisingSyncRepository,
  type InventoryAdRow,
  type InventoryAdSetRow,
  type InventoryCampaignRow,
  type InventoryEntityRow,
} from "../../src/repositories/advertising-inventory"
// biome-ignore lint/performance/noNamespaceImport: the seeds insert into several tables
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

type Tx = Parameters<Parameters<typeof withRolledBackTransaction>[1]>[0]

const T0 = new Date("2026-12-01T10:00:00Z")
const MINUTE_MS = 60_000
const at = (minutes: number) => new Date(T0.getTime() + minutes * MINUTE_MS)

const entity = (key: string, status: InventoryEntityRow["status"] = "active") =>
  ({
    key,
    name: `n-${key}`,
    configuredStatus: "ENABLED",
    effectiveStatus: "ELIGIBLE",
    status,
    providerStatus: "ELIGIBLE",
    statusReasons: [],
    reviewStatus: null,
    dailyBudget: null,
    lifetimeBudget: null,
    spendCap: null,
    budgetCurrency: null,
    startAt: null,
    endAt: null,
  }) satisfies InventoryEntityRow

const campaign = (key: string): InventoryCampaignRow => ({
  ...entity(key),
  objective: "SEARCH",
})
const adSet = (key: string, campaignKey: string): InventoryAdSetRow => ({
  ...entity(key),
  campaignKey,
})
const ad = (
  key: string,
  adSetKey: string,
  campaignKey: string,
): InventoryAdRow => ({
  ...entity(key),
  campaignKey,
  adSetKey,
  creativeKey: key,
  aliasKeys: [],
})

const adsOf = (tx: Tx, accountId: string) =>
  tx
    .select()
    .from(schema.advertisingAdModel)
    .where(eq(schema.advertisingAdModel.advertisingAccountId, accountId))

const findInventoryState = async (tx: Tx, accountId: string) => {
  const [row] = await tx
    .select()
    .from(schema.advertisingSyncStateModel)
    .where(eq(schema.advertisingSyncStateModel.advertisingAccountId, accountId))
  return row
}

const findFeed = async (tx: Tx, accountId: string) => {
  const [row] = await tx
    .select()
    .from(schema.advertisingChangeFeedModel)
    .where(
      eq(schema.advertisingChangeFeedModel.advertisingAccountId, accountId),
    )
  return row
}

describe.skipIf(!realDatabaseUrl())("advertising change feed", () => {
  const run = (
    fn: (input: {
      tx: Tx
      workspaceId: string
      accountId: string
      /** Marks the inventory pass finished cleanly at generation `generation`, last claimed at `claimedAt`. */
      finishInventory: (generation: number, claimedAt: Date) => Promise<void>
    }) => Promise<void>,
    network: "google" | "meta" = "google",
  ) =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-feed",
        suffix: String(Date.now()),
      })
      const [stored] = await advertisingInventoryRepository.upsertSeenAccounts(
        {
          credentialId: "cred-1",
          workspaceId,
          network,
          generation: 1,
          now: T0,
          accounts: [
            {
              accountKey: "1234567890",
              name: "Shop",
              currency: "USD",
              timezone: "Asia/Ho_Chi_Minh",
              status: "active",
              providerStatus: "ENABLED",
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
              nextSyncAt: at(600),
            },
          ],
        },
        tx,
      )
      const finishInventory = async (generation: number, claimedAt: Date) => {
        await tx
          .update(schema.advertisingSyncStateModel)
          .set({
            status: "idle",
            currentGeneration: generation,
            lastAttemptAt: claimedAt,
            lastSuccessAt: new Date(claimedAt.getTime() + MINUTE_MS),
            lastErrorCategory: null,
          })
          .where(
            eq(
              schema.advertisingSyncStateModel.advertisingAccountId,
              accountId,
            ),
          )
      }
      await fn({ tx, workspaceId, accountId, finishInventory })
    })

  const seed = (tx: Tx, now: Date) =>
    advertisingChangeFeedRepository.seedMissing({ limit: 100, now }, tx)

  const queue = (tx: Tx, now: Date, accountId: string) =>
    advertisingChangeFeedRepository
      .queueDue(
        {
          batchSize: 500,
          now,
          queuedUntil: new Date(now.getTime() + 10 * MINUTE_MS),
          stalledBefore: new Date(now.getTime() - 15 * MINUTE_MS),
          recheckAt: new Date(now.getTime() + 60 * MINUTE_MS),
        },
        tx,
      )
      .then((rows) =>
        rows.filter((row) => row.advertisingAccountId === accountId),
      )

  /** Seeds, queues and claims the account's poll; returns the pieces a worker holds. */
  const claimPoll = async (tx: Tx, workspaceId: string, accountId: string) => {
    await seed(tx, at(5))
    const [queued] = await queue(tx, at(6), accountId)
    const claimToken = "worker-1"
    const claimed = await advertisingChangeFeedRepository.claimRun(
      {
        advertisingAccountId: accountId,
        queueToken: queued?.queueToken as string,
        claimToken,
        now: at(6),
      },
      tx,
    )
    return {
      claimed,
      poll: {
        workspaceId,
        advertisingAccountId: accountId,
        claimToken,
        now: at(7),
      },
    }
  }

  test("a Google account gets a feed row only after a clean inventory pass, starting at that pass's claim time", () =>
    run(async ({ tx, accountId, finishInventory }) => {
      await seed(tx, at(1))
      expect(await findFeed(tx, accountId)).toBeUndefined()
      await finishInventory(1, at(2))
      await seed(tx, at(3))
      expect((await findFeed(tx, accountId))?.completedThrough).toEqual(at(2))
      // Seeding again never moves a watermark that is already running.
      await finishInventory(2, at(30))
      await seed(tx, at(31))
      expect((await findFeed(tx, accountId))?.completedThrough).toEqual(at(2))
    }))

  test("a failed inventory pass does not seed a feed row", () =>
    run(async ({ tx, accountId, finishInventory }) => {
      await finishInventory(1, at(2))
      await tx
        .update(schema.advertisingSyncStateModel)
        .set({ lastErrorCategory: "transient" })
        .where(
          eq(schema.advertisingSyncStateModel.advertisingAccountId, accountId),
        )
      await seed(tx, at(3))
      expect(await findFeed(tx, accountId)).toBeUndefined()
    }))

  test("a pass claimed after the last success and then retired unfinished does not count as a clean pass", () =>
    run(async ({ tx, accountId, finishInventory }) => {
      await finishInventory(1, at(2))
      // The scheduled pass comes due, is claimed (generation 2) and its worker dies.
      await tx
        .update(schema.advertisingSyncStateModel)
        .set({ nextSyncAt: at(60) })
        .where(
          eq(schema.advertisingSyncStateModel.advertisingAccountId, accountId),
        )
      const queuedPass = await advertisingSyncRepository.queueDue(
        {
          batchSize: 500,
          now: at(61),
          queuedUntil: at(71),
          stalledBefore: at(46),
        },
        tx,
      )
      const [ownQueued] = queuedPass.filter(
        (row) => row.advertisingAccountId === accountId,
      )
      await advertisingSyncRepository.claimRun(
        {
          advertisingAccountId: accountId,
          queueToken: ownQueued?.queueToken as string,
          claimToken: "dead-worker",
          now: at(61),
        },
        tx,
      )
      // Nobody heartbeats: the scanner takes it over, then the sync is switched off and the pass retired.
      const [takenOver] = (
        await advertisingSyncRepository.queueDue(
          {
            batchSize: 500,
            now: at(100),
            queuedUntil: at(110),
            stalledBefore: at(85),
          },
          tx,
        )
      ).filter((row) => row.advertisingAccountId === accountId)
      await advertisingSyncRepository.retirePass(
        {
          workspaceId: (await findInventoryState(tx, accountId))
            ?.workspaceId as string,
          advertisingAccountId: accountId,
          queueToken: takenOver?.queueToken as string,
          now: at(101),
        },
        tx,
      )
      const state = await findInventoryState(tx, accountId)
      expect(state?.status).toBe("idle")
      expect(state?.currentGeneration).toBe(2)
      await seed(tx, at(102))
      expect(await findFeed(tx, accountId)).toBeUndefined()
      const gate = await advertisingChangeFeedRepository.readInventoryGate(
        { advertisingAccountId: accountId },
        tx,
      )
      expect(gate?.lastAttemptAt?.getTime()).toBeGreaterThan(
        gate?.lastSuccessAt?.getTime() ?? 0,
      )
    }))

  test("a Meta account never gets a feed row", () =>
    run(async ({ tx, accountId, finishInventory }) => {
      await finishInventory(1, at(2))
      await seed(tx, at(3))
      expect(await findFeed(tx, accountId)).toBeUndefined()
    }, "meta"))

  test("the scanner queues a due poll once; a lost queued job comes back under the SAME token", () =>
    run(async ({ tx, accountId, finishInventory }) => {
      await finishInventory(1, at(2))
      await seed(tx, at(3))
      const [first] = await queue(tx, at(4), accountId)
      expect(first?.queueToken).toBeTruthy()
      expect(await queue(tx, at(5), accountId)).toHaveLength(0)
      const [again] = await queue(tx, at(20), accountId)
      expect(again?.queueToken).toBe(first?.queueToken)
    }))

  test("a due row of an account that cannot be read now is pushed an hour out, not queued", () =>
    run(async ({ tx, accountId, finishInventory }) => {
      await finishInventory(1, at(2))
      await seed(tx, at(3))
      await tx
        .update(schema.advertisingAccountModel)
        .set({ lifecycle: "accessLost" })
        .where(eq(schema.advertisingAccountModel.id, accountId))
      expect(await queue(tx, at(4), accountId)).toHaveLength(0)
      expect((await findFeed(tx, accountId))?.nextPollAt).toEqual(at(64))
    }))

  test("only the poll queued under the token can claim; a stale worker's settle and heartbeat change nothing", () =>
    run(async ({ tx, workspaceId, accountId, finishInventory }) => {
      await finishInventory(1, at(2))
      const { claimed, poll } = await claimPoll(tx, workspaceId, accountId)
      expect(claimed?.completedThrough).toEqual(at(2))
      expect(
        await advertisingChangeFeedRepository.claimRun(
          {
            advertisingAccountId: accountId,
            queueToken: "another",
            claimToken: "worker-2",
            now: at(7),
          },
          tx,
        ),
      ).toBeNull()
      const stale = { ...poll, claimToken: "old-worker" }
      expect(
        await advertisingChangeFeedRepository.settleRun(
          {
            ...stale,
            outcome: {
              kind: "success",
              completedThrough: at(100),
              foundChanges: true,
              pollIntervalMinutes: 10,
              nextPollAt: at(110),
            },
          },
          tx,
        ),
      ).toBe(false)
      expect(await advertisingChangeFeedRepository.heartbeat(stale, tx)).toBe(
        false,
      )
      expect((await findFeed(tx, accountId))?.completedThrough).toEqual(at(2))
    }))

  test("a settled poll moves the watermark and a postponed one leaves it", () =>
    run(async ({ tx, workspaceId, accountId, finishInventory }) => {
      await finishInventory(1, at(2))
      const { poll } = await claimPoll(tx, workspaceId, accountId)
      expect(
        await advertisingChangeFeedRepository.settleRun(
          {
            ...poll,
            outcome: { kind: "later", nextPollAt: at(9), waitReason: "budget" },
          },
          tx,
        ),
      ).toBe(true)
      const postponed = await findFeed(tx, accountId)
      expect(postponed?.completedThrough).toEqual(at(2))
      expect(postponed?.status).toBe("idle")
      expect(postponed?.lastErrorCategory).toBe("throttled")
    }))

  describe("applyTargetedInventory", () => {
    const apply = (
      tx: Tx,
      poll: {
        workspaceId: string
        advertisingAccountId: string
        claimToken: string
      },
      overrides: Partial<
        Parameters<typeof advertisingSyncRepository.applyTargetedInventory>[0]
      > = {},
    ) =>
      advertisingSyncRepository.applyTargetedInventory(
        {
          ...poll,
          now: at(8),
          expectedGeneration: 1,
          observedAt: at(8),
          unreadFields: { campaign: [], adSet: [] },
          campaigns: [campaign("c1")],
          adSets: [adSet("g1", "c1")],
          ads: [ad("g1~a1", "g1", "c1")],
          removed: { campaignKeys: [], adSetKeys: [], adKeys: [] },
          ...overrides,
        },
        tx,
      )

    test("writes the re-read rows while the full pass is idle on the generation read before the first request", () =>
      run(async ({ tx, workspaceId, accountId, finishInventory }) => {
        await finishInventory(1, at(2))
        const { poll } = await claimPoll(tx, workspaceId, accountId)
        expect(await apply(tx, poll)).toEqual({
          applied: true,
          unresolvedCount: 0,
        })
        const ads = await adsOf(tx, accountId)
        expect(ads.map((row) => row.adKey)).toEqual(["g1~a1"])
        expect(ads[0]?.lastSeenGeneration).toBe(1)
      }))

    test("is refused while the full pass is running, and when a full pass ran in between (generation moved)", () =>
      run(async ({ tx, workspaceId, accountId, finishInventory }) => {
        await finishInventory(1, at(2))
        const { poll } = await claimPoll(tx, workspaceId, accountId)
        await tx
          .update(schema.advertisingSyncStateModel)
          .set({ status: "running" })
          .where(
            eq(
              schema.advertisingSyncStateModel.advertisingAccountId,
              accountId,
            ),
          )
        expect(await apply(tx, poll)).toEqual({
          applied: false,
          reason: "fullPassActive",
        })
        await finishInventory(2, at(3))
        expect(await apply(tx, poll)).toEqual({
          applied: false,
          reason: "fullPassActive",
        })
        expect(await adsOf(tx, accountId)).toHaveLength(0)
      }))

    test("is refused for a worker that lost its claim", () =>
      run(async ({ tx, workspaceId, accountId, finishInventory }) => {
        await finishInventory(1, at(2))
        const { poll } = await claimPoll(tx, workspaceId, accountId)
        expect(await apply(tx, { ...poll, claimToken: "old-worker" })).toEqual({
          applied: false,
          reason: "notOwner",
        })
      }))

    test("a removed resource is marked deleted by itself: its children stay, they are re-read like any other", () =>
      run(async ({ tx, workspaceId, accountId, finishInventory }) => {
        await finishInventory(1, at(2))
        const { poll } = await claimPoll(tx, workspaceId, accountId)
        await apply(tx, poll)
        await apply(tx, poll, {
          campaigns: [],
          adSets: [],
          ads: [],
          removed: { campaignKeys: ["c1"], adSetKeys: [], adKeys: [] },
        })
        const [removedCampaign] = await tx
          .select()
          .from(schema.advertisingCampaignModel)
          .where(
            eq(schema.advertisingCampaignModel.advertisingAccountId, accountId),
          )
        expect(removedCampaign?.status).toBe("deleted")
        expect(removedCampaign?.tombstonedAt).toEqual(at(8))
        const [childAd] = await tx
          .select()
          .from(schema.advertisingAdModel)
          .where(
            and(
              eq(schema.advertisingAdModel.adKey, "g1~a1"),
              eq(schema.advertisingAdModel.advertisingAccountId, accountId),
            ),
          )
        expect(childAd?.tombstonedAt).toBeNull()
        expect(childAd?.status).toBe("active")
      }))

    test("counts a child whose parent is unknown instead of calling it applied", () =>
      run(async ({ tx, workspaceId, accountId, finishInventory }) => {
        await finishInventory(1, at(2))
        const { poll } = await claimPoll(tx, workspaceId, accountId)
        expect(
          await apply(tx, poll, {
            campaigns: [],
            adSets: [adSet("g9", "missing-campaign")],
            ads: [ad("g9~a9", "g9", "missing-campaign")],
          }),
        ).toEqual({ applied: true, unresolvedCount: 2 })
      }))
  })

  test("a reconcile request makes a waiting inventory pass due now and keeps the generation a covering pass must exceed", () =>
    run(async ({ tx, workspaceId, accountId, finishInventory }) => {
      await finishInventory(3, at(2))
      const { poll } = await claimPoll(tx, workspaceId, accountId)
      expect(
        await advertisingChangeFeedRepository.requestReconcile(
          { ...poll, afterGeneration: 3 },
          tx,
        ),
      ).toBe(true)
      await advertisingChangeFeedRepository.requestReconcile(
        { ...poll, afterGeneration: 2 },
        tx,
      )
      expect((await findFeed(tx, accountId))?.reconcileAfterGeneration).toBe(3)
      const [inventory] = await tx
        .select()
        .from(schema.advertisingSyncStateModel)
        .where(
          eq(schema.advertisingSyncStateModel.advertisingAccountId, accountId),
        )
      expect(inventory?.nextSyncAt?.getTime()).toBeLessThanOrEqual(
        poll.now.getTime(),
      )
    }))

  test("a reconcile request never touches the inventory pass of a worker that lost its claim", () =>
    run(async ({ tx, workspaceId, accountId, finishInventory }) => {
      await finishInventory(3, at(2))
      const { poll } = await claimPoll(tx, workspaceId, accountId)
      expect(
        await advertisingChangeFeedRepository.requestReconcile(
          { ...poll, claimToken: "old-worker", afterGeneration: 3 },
          tx,
        ),
      ).toBe(false)
      expect(
        (await findFeed(tx, accountId))?.reconcileAfterGeneration,
      ).toBeNull()
    }))
})
