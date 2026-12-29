// @vitest-environment node

/**
 * The ad inventory (Stage 2 PR 1) against a real PostgreSQL: fenced writes, the
 * tombstone rule (only a complete pass, only a second miss 24 h after the
 * first, never from a cut read or lost access), the claim, the ownership
 * parity and the bounded account deletion. Every case runs in a rolled-back
 * transaction. Skipped unless `DATABASE_URL` points at a database with the
 * `Advertising*` tables.
 */

import { eq } from "drizzle-orm"

import { describe, expect, test } from "vitest"
import { type DatabaseClient, db } from "../../src/client"
import { adsAdOwnershipRepository } from "../../src/repositories/ads-ad-ownership"
import {
  advertisingInventoryRepository,
  advertisingSyncRepository,
  type InventoryAdRow,
  type InventoryAdSetRow,
  type InventoryCampaignRow,
  TOMBSTONE_MIN_GAP_MS,
} from "../../src/repositories/advertising-inventory"
// biome-ignore lint/performance/noNamespaceImport: the seeds insert into several tables
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const entity = (key: string) => ({
  key,
  name: `name ${key}`,
  configuredStatus: null,
  effectiveStatus: null,
  status: "active" as const,
  providerStatus: null,
  statusReasons: [],
  reviewStatus: null,
  dailyBudget: null,
  lifetimeBudget: null,
  spendCap: null,
  budgetCurrency: null,
  startAt: null,
  endAt: null,
})
const campaign = (key: string): InventoryCampaignRow => ({
  ...entity(key),
  objective: null,
  bidStrategy: null,
  budgetKey: null,
  isBudgetShared: null,
  budgetReferenceCount: null,
})
const adSet = (key: string, campaignKey: string): InventoryAdSetRow => ({
  ...entity(key),
  campaignKey,
  bidStrategy: null,
  bidAmount: null,
})
const NOTHING_UNREAD = { campaign: [], adSet: [] } as const
const ad = (
  key: string,
  campaignKey: string,
  adSetKey: string,
  aliasKeys: string[] = [],
): InventoryAdRow => ({
  ...entity(key),
  campaignKey,
  adSetKey,
  creativeKey: null,
  aliasKeys,
})

const T0 = new Date("2026-12-01T10:00:00Z")
/** What the deletion slices are given: the account was tombstoned at T0, the retention cutoff is just after it. */
const deletionCutoff = {
  now: T0,
  tombstonedBefore: new Date(T0.getTime() + 1),
  isAttentionEnabled: true,
}

/** The network proved the account gone at T0 (the state the deletion job selects). */
const markAccountDeleted = (tx: DatabaseClient, accountId: string) =>
  tx
    .update(schema.advertisingAccountModel)
    .set({ lifecycle: "deleted", tombstonedAt: T0 })
    .where(eq(schema.advertisingAccountModel.id, accountId))
const DAY = TOMBSTONE_MIN_GAP_MS

type Tx = Parameters<Parameters<typeof withRolledBackTransaction>[1]>[0]

/** Makes the account's row due at `now` and queues it like the scanner; returns the queue token. */
const queuePass = async (tx: Tx, accountId: string, now: Date) => {
  await tx
    .update(schema.advertisingSyncStateModel)
    .set({
      status: "idle",
      nextSyncAt: now,
      claimToken: null,
      queueToken: null,
    })
    .where(eq(schema.advertisingSyncStateModel.advertisingAccountId, accountId))
  const queued = await advertisingSyncRepository.queueDue(
    {
      batchSize: 500,
      now,
      queuedUntil: new Date(now.getTime() + 600_000),
      stalledBefore: new Date(now.getTime() - 900_000),
    },
    tx,
  )
  const queuedPass = queued.find(
    (row) => row.advertisingAccountId === accountId,
  )
  expect(queuedPass).toBeDefined()
  return queuedPass?.queueToken as string
}

describe.skipIf(!realDatabaseUrl())("advertising inventory", () => {
  const run = (
    fn: (input: {
      tx: Parameters<Parameters<typeof withRolledBackTransaction>[1]>[0]
      workspaceId: string
      accountId: string
      /** Claims a run and returns the pass identity (token + generation). */
      claim: (now: Date) => Promise<{
        workspaceId: string
        advertisingAccountId: string
        claimToken: string
        generation: number
        now: Date
      }>
    }) => Promise<void>,
  ) =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-inventory",
        suffix: String(Date.now()),
      })
      const [stored] = await advertisingInventoryRepository.upsertSeenAccounts(
        {
          credentialId: "cred-1",
          workspaceId,
          network: "meta",
          generation: 1,
          now: T0,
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
              nextSyncAt: T0,
            },
          ],
        },
        tx,
      )
      await fn({
        tx,
        workspaceId,
        accountId,
        claim: async (now) => {
          const claimToken = `token-${Math.random()}`
          const queueToken = await queuePass(tx, accountId, now)
          const claimed = await advertisingSyncRepository.claimRun(
            { advertisingAccountId: accountId, queueToken, claimToken, now },
            tx,
          )
          expect(claimed).not.toBeNull()
          return {
            workspaceId,
            advertisingAccountId: accountId,
            claimToken,
            generation: claimed?.generation ?? 0,
            now,
          }
        },
      })
    })

  const finish = (
    tx: Parameters<Parameters<typeof withRolledBackTransaction>[1]>[0],
    pass: Awaited<
      ReturnType<Parameters<Parameters<typeof run>[0]>[0]["claim"]>
    >,
  ) =>
    advertisingSyncRepository.settleRun(
      {
        ...pass,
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

  const live = async (
    tx: Parameters<Parameters<typeof withRolledBackTransaction>[1]>[0],
    accountId: string,
  ) => {
    const rows = await tx
      .select({
        key: schema.advertisingAdModel.adKey,
        tombstonedAt: schema.advertisingAdModel.tombstonedAt,
        firstMissedAt: schema.advertisingAdModel.firstMissedAt,
        status: schema.advertisingAdModel.status,
      })
      .from(schema.advertisingAdModel)
      .where(eq(schema.advertisingAdModel.advertisingAccountId, accountId))
    return new Map(rows.map((row) => [row.key, row]))
  }

  const pass = (
    p: Awaited<ReturnType<Parameters<Parameters<typeof run>[0]>[0]["claim"]>>,
    over: Partial<
      Parameters<typeof advertisingSyncRepository.applyInventoryPass>[0]
    >,
  ) => ({
    ...p,
    observedAt: p.now,
    unreadFields: NOTHING_UNREAD,
    isComplete: true,
    campaigns: [campaign("c1")],
    adSets: [adSet("s1", "c1")],
    ads: [ad("a1", "c1", "s1"), ad("a2", "c1", "s1")],
    ...over,
  })

  test("an ad set the pass lists but cannot write is unstored even when one of its ads looks it up as a parent", () =>
    run(async ({ tx, claim, accountId }) => {
      const first = await claim(T0)
      await advertisingSyncRepository.applyInventoryPass(pass(first, {}), tx)
      await finish(tx, first)
      const second = await claim(new Date(T0.getTime() + DAY + 1))
      const result = await advertisingSyncRepository.applyInventoryPass(
        pass(second, {
          // The listed ad set names a campaign the pass does not know: it cannot be written.
          adSets: [adSet("s1", "c-unknown")],
          ads: [ad("a1", "c1", "s1"), ad("a2", "c1", "s1")],
        }),
        tx,
      )
      expect(result.applied && result.unstoredKeys.adSet).toEqual(["s1"])
      expect(result.applied && result.storedKeys.adSet).toEqual([])
      const [storedAdSet] = await tx
        .select({ firstMissedAt: schema.advertisingAdSetModel.firstMissedAt })
        .from(schema.advertisingAdSetModel)
        .where(eq(schema.advertisingAdSetModel.advertisingAccountId, accountId))
      expect(storedAdSet?.firstMissedAt).toBeNull()
    }))

  test("an object listed but not stored loses its miss mark (observed), so a later miss starts the 24 h count again", () =>
    run(async ({ tx, claim, accountId }) => {
      const at = (hours: number) => new Date(T0.getTime() + hours * 3_600_000)
      const first = await claim(at(0))
      await advertisingSyncRepository.applyInventoryPass(pass(first, {}), tx)
      await finish(tx, first)
      // Hour 1: a2 missing (first miss).
      const missing = await claim(at(1))
      await advertisingSyncRepository.applyInventoryPass(
        pass(missing, { ads: [ad("a1", "c1", "s1")] }),
        tx,
      )
      await finish(tx, missing)
      expect((await live(tx, accountId)).get("a2")?.firstMissedAt).toEqual(
        at(1),
      )
      // Hour 25: a2 listed, but under an ad set the pass cannot store.
      const unstored = await claim(at(25))
      await advertisingSyncRepository.applyInventoryPass(
        pass(unstored, {
          ads: [ad("a1", "c1", "s1"), ad("a2", "c1", "s-unknown")],
        }),
        tx,
      )
      await finish(tx, unstored)
      expect((await live(tx, accountId)).get("a2")?.firstMissedAt).toBeNull()
      // Hour 26: a2 missing again: a new first miss, no tombstone.
      const missingAgain = await claim(at(26))
      await advertisingSyncRepository.applyInventoryPass(
        pass(missingAgain, { ads: [ad("a1", "c1", "s1")] }),
        tx,
      )
      const a2 = (await live(tx, accountId)).get("a2")
      expect(a2?.tombstonedAt).toBeNull()
      expect(a2?.firstMissedAt).toEqual(at(26))
    }))

  test("a write with a stale claim token or generation writes nothing (fencing)", () =>
    run(async ({ tx, claim, accountId }) => {
      const owned = await claim(T0)
      const stale = { ...owned, claimToken: "someone-else" }
      expect(
        (
          await advertisingSyncRepository.applyInventoryPass(
            pass(stale, {}),
            tx,
          )
        ).applied,
      ).toBe(false)
      const oldGeneration = { ...owned, generation: owned.generation - 1 }
      expect(
        (
          await advertisingSyncRepository.applyInventoryPass(
            pass(oldGeneration, {}),
            tx,
          )
        ).applied,
      ).toBe(false)
      expect((await live(tx, accountId)).size).toBe(0)
      expect(
        (
          await advertisingSyncRepository.applyInventoryPass(
            pass(owned, {}),
            tx,
          )
        ).applied,
      ).toBe(true)
      expect((await live(tx, accountId)).size).toBe(2)
    }))

  test("only the pass queued under a token takes the run, and only once (a duplicate or late job finds nothing)", () =>
    run(async ({ tx, accountId }) => {
      const token = await queuePass(tx, accountId, T0)
      const take = (queueToken: string, claimToken: string) =>
        advertisingSyncRepository.claimRun(
          { advertisingAccountId: accountId, queueToken, claimToken, now: T0 },
          tx,
        )
      expect(await take("another-token", "x")).toBeNull()
      const first = await take(token, "a")
      expect(first?.generation).toBe(1)
      // The same job again (a duplicate in the queue, a retry): the token is spent.
      expect(await take(token, "b")).toBeNull()
      await finish(tx, {
        workspaceId: "ignored",
        advertisingAccountId: accountId,
        claimToken: "a",
        generation: 1,
        now: T0,
      })
      // Even after the run ended and the row is idle again, the old token claims nothing.
      expect(await take(token, "c")).toBeNull()
    }))

  test("a complete pass tombstones an object only on a second miss 24 hours after the first", () =>
    run(async ({ tx, claim, accountId }) => {
      const first = await claim(T0)
      await advertisingSyncRepository.applyInventoryPass(pass(first, {}), tx)
      await finish(tx, first)

      // First miss (a2 gone): marked, still live.
      const second = await claim(new Date(T0.getTime() + 3_600_000))
      await advertisingSyncRepository.applyInventoryPass(
        pass(second, { ads: [ad("a1", "c1", "s1")] }),
        tx,
      )
      await finish(tx, second)
      let rows = await live(tx, accountId)
      expect(rows.get("a2")?.firstMissedAt).not.toBeNull()
      expect(rows.get("a2")?.tombstonedAt).toBeNull()

      // A second miss less than 24 h after the first: still live.
      const third = await claim(new Date(T0.getTime() + 2 * 3_600_000))
      await advertisingSyncRepository.applyInventoryPass(
        pass(third, { ads: [ad("a1", "c1", "s1")] }),
        tx,
      )
      await finish(tx, third)
      expect((await live(tx, accountId)).get("a2")?.tombstonedAt).toBeNull()

      // A second miss 24 h after the first: tombstoned.
      const fourth = await claim(new Date(T0.getTime() + DAY + 3_600_000))
      const result = await advertisingSyncRepository.applyInventoryPass(
        pass(fourth, { ads: [ad("a1", "c1", "s1")] }),
        tx,
      )
      rows = await live(tx, accountId)
      expect(result).toMatchObject({ applied: true })
      expect(rows.get("a2")?.tombstonedAt).not.toBeNull()
      // Absence alone never says the network deleted it (an archived Meta ad is absent too).
      expect(rows.get("a2")?.status).toBe("unlisted")
      expect(rows.get("a1")?.tombstonedAt).toBeNull()
    }))

  test("an object the network reported deleted keeps that word when it is tombstoned", () =>
    run(async ({ tx, claim, accountId }) => {
      const first = await claim(T0)
      await advertisingSyncRepository.applyInventoryPass(
        pass(first, {
          ads: [
            ad("a1", "c1", "s1"),
            { ...ad("a2", "c1", "s1"), status: "deleted" as const },
          ],
        }),
        tx,
      )
      await finish(tx, first)
      const second = await claim(new Date(T0.getTime() + 3_600_000))
      await advertisingSyncRepository.applyInventoryPass(
        pass(second, { ads: [ad("a1", "c1", "s1")] }),
        tx,
      )
      await finish(tx, second)
      const third = await claim(new Date(T0.getTime() + DAY + 3_600_000))
      await advertisingSyncRepository.applyInventoryPass(
        pass(third, { ads: [ad("a1", "c1", "s1")] }),
        tx,
      )
      const rows = await live(tx, accountId)
      expect(rows.get("a2")?.tombstonedAt).not.toBeNull()
      // Tombstoning must not turn the network's own "deleted" into "no longer listed".
      expect(rows.get("a2")?.status).toBe("deleted")
    }))

  test("a cut (incomplete) read never marks or tombstones, even long after the first miss", () =>
    run(async ({ tx, claim, accountId }) => {
      const first = await claim(T0)
      await advertisingSyncRepository.applyInventoryPass(pass(first, {}), tx)
      await finish(tx, first)
      const cut = await claim(new Date(T0.getTime() + 5 * DAY))
      await advertisingSyncRepository.applyInventoryPass(
        pass(cut, { isComplete: false, ads: [ad("a1", "c1", "s1")] }),
        tx,
      )
      const rows = await live(tx, accountId)
      expect(rows.get("a2")?.firstMissedAt).toBeNull()
      expect(rows.get("a2")?.tombstonedAt).toBeNull()
    }))

  test("an object that comes back after a miss is live again", () =>
    run(async ({ tx, claim, accountId }) => {
      const first = await claim(T0)
      await advertisingSyncRepository.applyInventoryPass(pass(first, {}), tx)
      await finish(tx, first)
      const miss = await claim(new Date(T0.getTime() + 3_600_000))
      await advertisingSyncRepository.applyInventoryPass(
        pass(miss, { ads: [ad("a1", "c1", "s1")] }),
        tx,
      )
      await finish(tx, miss)
      const back = await claim(new Date(T0.getTime() + 2 * 3_600_000))
      await advertisingSyncRepository.applyInventoryPass(pass(back, {}), tx)
      expect((await live(tx, accountId)).get("a2")?.firstMissedAt).toBeNull()
    }))

  test("object labels give each stored object's name and its account's currency, keyed by network, level and key", () =>
    run(async ({ tx, claim, workspaceId }) => {
      const first = await claim(T0)
      await advertisingSyncRepository.applyInventoryPass(pass(first, {}), tx)

      const labels = await advertisingInventoryRepository.findObjectLabels(
        {
          workspaceId,
          objects: [
            { network: "meta", level: "campaign", key: "c1" },
            { network: "meta", level: "adSet", key: "s1" },
            { network: "meta", level: "ad", key: "a2" },
            { network: "meta", level: "ad", key: "not-stored" },
          ],
        },
        tx,
      )

      expect(Object.fromEntries(labels)).toEqual({
        "meta:campaign:c1": { name: "name c1", currency: "USD" },
        "meta:adSet:s1": { name: "name s1", currency: "USD" },
        "meta:ad:a2": { name: "name a2", currency: "USD" },
      })
    }))

  test("lost access turns the account accessLost and deletes nothing", () =>
    run(async ({ tx, claim, workspaceId, accountId }) => {
      const first = await claim(T0)
      await advertisingSyncRepository.applyInventoryPass(pass(first, {}), tx)
      await finish(tx, first)
      await advertisingInventoryRepository.syncAccessPaths(
        {
          workspaceId,
          generation: 1,
          now: T0,
          accessByAccountId: new Map([
            [
              accountId,
              [
                {
                  accountKey: "act_1",
                  authorizationKind: "facebookAdsWorkspace",
                  authorizationId: "99",
                  loginCustomerId: null,
                },
              ],
            ],
          ]),
        },
        tx,
      )
      await advertisingInventoryRepository.markAuthorizationLost(
        {
          workspaceId,
          kind: "facebookAdsWorkspace",
          id: "99",
          errorCategory: "reconnectRequired",
          now: T0,
          advertisingAccountIds: [accountId],
        },
        tx,
      )
      await advertisingInventoryRepository.reconcileAccessLifecycle(
        {
          workspaceId,
          network: "meta",
          now: T0,
          advertisingAccountIds: [accountId],
        },
        tx,
      )
      const account = await advertisingInventoryRepository.findAccount(
        { workspaceId, id: accountId },
        tx,
      )
      expect(account?.lifecycle).toBe("accessLost")
      expect(account?.tombstonedAt).toBeNull()
      expect((await live(tx, accountId)).size).toBe(2)
    }))

  test("an account a verified listing stops showing turns accessLost and is never deleted, however long it stays missing", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      await advertisingInventoryRepository.syncAccessPaths(
        {
          workspaceId,
          generation: 1,
          now: T0,
          accessByAccountId: new Map([
            [
              accountId,
              [
                {
                  accountKey: "act_1",
                  authorizationKind: "facebookAdsWorkspace",
                  authorizationId: "99",
                  loginCustomerId: null,
                },
              ],
            ],
          ]),
        },
        tx,
      )
      for (const day of [1, 2, 30]) {
        // The authorization is read to its end and the account is not in it.
        await advertisingInventoryRepository.markUnseenAccessLost(
          {
            workspaceId,
            generation: 1 + day,
            now: new Date(T0.getTime() + day * DAY),
            advertisingAccountIds: [accountId],
            verifiedAuthorizations: [
              { kind: "facebookAdsWorkspace", id: "99" },
            ],
          },
          tx,
        )
        await advertisingInventoryRepository.reconcileAccessLifecycle(
          {
            workspaceId,
            network: "meta",
            now: new Date(T0.getTime() + day * DAY),
            advertisingAccountIds: [accountId],
          },
          tx,
        )
      }
      const account = await advertisingInventoryRepository.findAccount(
        { workspaceId, id: accountId },
        tx,
      )
      expect(account?.lifecycle).toBe("accessLost")
      expect(account?.tombstonedAt).toBeNull()
    }))

  test("the parity check compares ownership with the inventory, aliases and the campaign fallback included", () =>
    run(async ({ tx, claim, workspaceId }) => {
      const first = await claim(T0)
      await advertisingSyncRepository.applyInventoryPass(
        pass(first, {
          ads: [ad("a1", "c1", "s1", ["creative-1"]), ad("a2", "c1", "s1")],
        }),
        tx,
      )
      await adsAdOwnershipRepository.upsertMany(
        {
          workspaceId,
          ads: [
            {
              network: "meta",
              adKey: "a1",
              adAccountId: "act_1",
              campaignId: "c1",
            },
            {
              network: "meta",
              adKey: "creative-1",
              adAccountId: "act_1",
              // The inventory files this ad under c1.
              campaignId: "c9",
            },
            {
              network: "meta",
              adKey: "a2",
              adAccountId: "act_other",
              campaignId: "c1",
            },
            {
              network: "meta",
              adKey: "ghost",
              adAccountId: "act_1",
              campaignId: null,
            },
            {
              network: "meta",
              adKey: "ghost-in-gone-campaign",
              adAccountId: "act_1",
              campaignId: "c-gone",
            },
          ],
        },
        tx,
      )
      const rows = await advertisingSyncRepository.getOwnershipParity(
        { workspaceId },
        tx,
      )
      const meta = rows.find((row) => row.network === "meta")
      expect(meta).toMatchObject({
        matched: 2,
        onlyOwnership: 2,
        onlyInventory: 0,
        differentAccount: 1,
        differentCampaign: 1,
        // c1 with act_1 is known; c1 with act_other is under another account; c9 and c-gone are not known.
        campaignMatched: 1,
        campaignDifferentAccount: 1,
        campaignOnlyOwnership: 2,
      })
    }))

  test("an account is deleted in bounded slices, children before the account", () =>
    run(async ({ tx, claim, workspaceId, accountId }) => {
      const first = await claim(T0)
      await advertisingSyncRepository.applyInventoryPass(pass(first, {}), tx)
      await markAccountDeleted(tx, accountId)
      let calls = 0
      let gone = false
      while (!gone) {
        gone = (
          await advertisingSyncRepository.deleteAccountSlice(
            {
              workspaceId,
              advertisingAccountId: accountId,
              limit: 1,
              ...deletionCutoff,
            },
            tx,
          )
        ).gone
        calls += 1
        expect(calls).toBeLessThan(20)
      }
      expect(
        await advertisingInventoryRepository.findAccount(
          { workspaceId, id: accountId },
          tx,
        ),
      ).toBeNull()
      expect((await live(tx, accountId)).size).toBe(0)
    }))

  test("deleting the workspace removes the inventory", () =>
    run(async ({ tx, claim, workspaceId, accountId }) => {
      const first = await claim(T0)
      await advertisingSyncRepository.applyInventoryPass(pass(first, {}), tx)
      await tx
        .delete(schema.workspaceModel)
        .where(eq(schema.workspaceModel.id, workspaceId))
      expect((await live(tx, accountId)).size).toBe(0)
      expect(
        await advertisingInventoryRepository.findAccount(
          { workspaceId, id: accountId },
          tx,
        ),
      ).toBeNull()
    }))

  /** One campaign and ad set with `count` ads, every row tombstoned long ago. */
  const seedTombstoned = async (
    tx: Parameters<Parameters<typeof withRolledBackTransaction>[1]>[0],
    input: {
      workspaceId: string
      accountId: string
      claim: (now: Date) => Promise<Parameters<typeof finish>[1]>
      count: number
    },
  ) => {
    const first = await input.claim(T0)
    await advertisingSyncRepository.applyInventoryPass(
      pass(first, { ads: [ad("a0", "c1", "s1")] }),
      tx,
    )
    const [adSetRow] = await tx
      .select({
        id: schema.advertisingAdSetModel.id,
        campaignId: schema.advertisingAdSetModel.advertisingCampaignId,
      })
      .from(schema.advertisingAdSetModel)
      .where(
        eq(schema.advertisingAdSetModel.advertisingAccountId, input.accountId),
      )
    const extra = Array.from({ length: input.count - 1 }, (_, index) => ({
      workspaceId: input.workspaceId,
      network: "meta" as const,
      adKey: `bulk-${index}`,
      advertisingAccountId: input.accountId,
      advertisingCampaignId: adSetRow?.campaignId as string,
      advertisingAdSetId: adSetRow?.id as string,
      campaignKey: "c1",
      adSetKey: "s1",
    }))
    for (let from = 0; from < extra.length; from += 500) {
      await tx
        .insert(schema.advertisingAdModel)
        .values(extra.slice(from, from + 500))
    }
    const old = new Date(T0.getTime() - 200 * DAY)
    for (const table of [
      schema.advertisingAdModel,
      schema.advertisingAdSetModel,
      schema.advertisingCampaignModel,
    ]) {
      await tx
        .update(table)
        .set({ tombstonedAt: old })
        .where(eq(table.advertisingAccountId, input.accountId))
    }
  }

  const counts = async (
    tx: Parameters<Parameters<typeof withRolledBackTransaction>[1]>[0],
    accountId: string,
  ) => {
    const count = async (
      table:
        | typeof schema.advertisingAdModel
        | typeof schema.advertisingAdSetModel
        | typeof schema.advertisingCampaignModel,
    ) =>
      (
        await tx
          .select({ id: table.id })
          .from(table)
          .where(eq(table.advertisingAccountId, accountId))
      ).length
    return {
      ads: await count(schema.advertisingAdModel),
      adSets: await count(schema.advertisingAdSetModel),
      campaigns: await count(schema.advertisingCampaignModel),
    }
  }

  test("tombstone cleanup never deletes a parent that still has children: thousands of ads drain in bounded calls first", () =>
    run(async ({ tx, claim, workspaceId, accountId }) => {
      await seedTombstoned(tx, { workspaceId, accountId, claim, count: 1500 })
      const before = new Date(T0)
      const limit = 400

      const first = await advertisingSyncRepository.deleteTombstoned(
        { before, limit },
        tx,
      )
      // One bounded batch of ads; the ad set and campaign still have children.
      expect(first).toBe(limit)
      expect(await counts(tx, accountId)).toEqual({
        ads: 1100,
        adSets: 1,
        campaigns: 1,
      })

      await advertisingSyncRepository.deleteTombstoned({ before, limit }, tx)
      await advertisingSyncRepository.deleteTombstoned({ before, limit }, tx)
      expect(await counts(tx, accountId)).toEqual({
        ads: 300,
        adSets: 1,
        campaigns: 1,
      })

      // The call that removes the last ads is the first one where the ad set and the campaign are childless.
      await advertisingSyncRepository.deleteTombstoned({ before, limit }, tx)
      expect(await counts(tx, accountId)).toEqual({
        ads: 0,
        adSets: 0,
        campaigns: 0,
      })
    }))

  test("a parent waits for a child whose own retention has not passed", () =>
    run(async ({ tx, claim, workspaceId, accountId }) => {
      await seedTombstoned(tx, { workspaceId, accountId, claim, count: 3 })
      // One ad was tombstoned only yesterday: it stays, so its ad set and campaign stay too.
      await tx
        .update(schema.advertisingAdModel)
        .set({ tombstonedAt: new Date(T0.getTime() + DAY) })
        .where(eq(schema.advertisingAdModel.adKey, "a0"))
      for (let call = 0; call < 4; call += 1) {
        await advertisingSyncRepository.deleteTombstoned(
          { before: new Date(T0), limit: 100 },
          tx,
        )
      }
      expect(await counts(tx, accountId)).toEqual({
        ads: 1,
        adSets: 1,
        campaigns: 1,
      })
    }))

  test("account deletion drains jobs, sync states and access paths too, then removes the account", () =>
    run(async ({ tx, claim, workspaceId, accountId }) => {
      await seedTombstoned(tx, { workspaceId, accountId, claim, count: 5 })
      await markAccountDeleted(tx, accountId)
      await advertisingSyncRepository.requestPass(
        {
          workspaceId,
          advertisingAccountId: accountId,
          requestedBy: null,
          now: T0,
          cooldownMs: 0,
          queueExpiresAt: new Date(T0.getTime() + 600_000),
        },
        tx,
      )
      let calls = 0
      let gone = false
      while (!gone) {
        gone = (
          await advertisingSyncRepository.deleteAccountSlice(
            {
              workspaceId,
              advertisingAccountId: accountId,
              limit: 2,
              ...deletionCutoff,
            },
            tx,
          )
        ).gone
        calls += 1
        expect(calls).toBeLessThan(20)
      }
      expect(
        await advertisingInventoryRepository.findAccount(
          { workspaceId, id: accountId },
          tx,
        ),
      ).toBeNull()
      expect(
        (
          await tx
            .select({ id: schema.advertisingSyncJobModel.id })
            .from(schema.advertisingSyncJobModel)
            .where(
              eq(
                schema.advertisingSyncJobModel.advertisingAccountId,
                accountId,
              ),
            )
        ).length,
      ).toBe(0)
    }))
})

describe.skipIf(!realDatabaseUrl())(
  "advertising inventory deletion under a lock",
  () => {
    test("a child row locked by another transaction keeps the account: a batch that deleted nothing is not an empty table", async () => {
      // Committed fixture (a second connection must see it); removed again with the workspace.
      const { workspaceId } = await seedOwnerWorkspace(db, {
        prefix: "ads-inventory-lock",
        suffix: String(Date.now()),
      })
      try {
        const [stored] =
          await advertisingInventoryRepository.upsertSeenAccounts(
            {
              credentialId: "cred-1",
              workspaceId,
              network: "meta",
              generation: 1,
              now: T0,
              accounts: [
                {
                  accountKey: "act_lock",
                  name: null,
                  currency: "USD",
                  timezone: "UTC",
                  status: "active",
                  providerStatus: null,
                  lifecycle: "active",
                },
              ],
            },
            db,
          )
        const accountId = stored?.id as string
        await advertisingInventoryRepository.ensureSyncStates(
          {
            workspaceId,
            states: [
              {
                advertisingAccountId: accountId,
                cadenceMinutes: 60,
                nextSyncAt: T0,
              },
            ],
          },
          db,
        )
        const claimToken = "lock-token"
        const queued = await advertisingSyncRepository.queueDue(
          {
            batchSize: 500,
            now: T0,
            queuedUntil: new Date(T0.getTime() + 600_000),
            stalledBefore: new Date(T0.getTime() - 900_000),
          },
          db,
        )
        const claimed = await advertisingSyncRepository.claimRun(
          {
            advertisingAccountId: accountId,
            queueToken:
              queued.find((row) => row.advertisingAccountId === accountId)
                ?.queueToken ?? "",
            claimToken,
            now: T0,
          },
          db,
        )
        await advertisingSyncRepository.applyInventoryPass(
          {
            workspaceId,
            advertisingAccountId: accountId,
            claimToken,
            generation: claimed?.generation ?? 0,
            now: T0,
            observedAt: T0,
            unreadFields: NOTHING_UNREAD,
            isComplete: true,
            campaigns: [campaign("c1")],
            adSets: [adSet("s1", "c1")],
            ads: [ad("a1", "c1", "s1"), ad("a2", "c1", "s1")],
          },
          db,
        )
        await markAccountDeleted(db, accountId)
        await db.transaction(async (holder) => {
          await holder
            .select({ id: schema.advertisingAdModel.id })
            .from(schema.advertisingAdModel)
            .where(
              eq(schema.advertisingAdModel.advertisingAccountId, accountId),
            )
            .for("update")
          const input = {
            workspaceId,
            advertisingAccountId: accountId,
            limit: 10,
            ...deletionCutoff,
          }
          // Every ad is locked: the batch deletes nothing, yet the account must stay.
          expect(
            (await advertisingSyncRepository.deleteAccountSlice(input, db))
              .gone,
          ).toBe(false)
          expect(
            await advertisingInventoryRepository.findAccount(
              { workspaceId, id: accountId },
              db,
            ),
          ).not.toBeNull()
        })
        let calls = 0
        let gone = false
        while (!gone) {
          gone = (
            await advertisingSyncRepository.deleteAccountSlice(
              {
                workspaceId,
                advertisingAccountId: accountId,
                limit: 10,
                ...deletionCutoff,
              },
              db,
            )
          ).gone
          calls += 1
          expect(calls).toBeLessThan(10)
        }
        expect(
          await advertisingInventoryRepository.findAccount(
            { workspaceId, id: accountId },
            db,
          ),
        ).toBeNull()
      } finally {
        await db
          .delete(schema.workspaceModel)
          .where(eq(schema.workspaceModel.id, workspaceId))
      }
    })
  },
)
