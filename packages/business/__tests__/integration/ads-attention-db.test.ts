// @vitest-environment node

/**
 * "Needs attention" design B against a real Postgres: the writers (inventory
 * run, discovery) compute the inventory and account kinds for what they just
 * wrote, the health scanner only sync health from durable due work, all of
 * them under one gate per ad account. One test per reproduction of the three
 * reviews (`out/plan/ads-stage-2-pr2-progress.md`), plus the gate under
 * concurrency, a large account applied in bounded transactions and a dead
 * worker. Commits for real, so every test deletes its workspace afterwards.
 */

import { and, db, eq } from "@chatbotx.io/database/client"
import type {
  AdvertisingAccessStatus,
  AdvertisingNetwork,
  AdvertisingSyncErrorCategory,
} from "@chatbotx.io/database/partials"
import {
  type AdsAttentionAccountKey,
  adsAttentionGateRepository,
  adsAttentionRepository,
  advertisingInventoryRepository,
  advertisingSyncRepository,
  type InventoryAdRow,
  type InventoryAdSetRow,
  type InventoryCampaignRow,
  type InventoryEntityRow,
  type InventoryUnreadFields,
} from "@chatbotx.io/database/repositories"
import {
  adsAttentionAccountModel,
  adsAttentionChangeModel,
  adsAttentionEventModel,
  adsAttentionItemModel,
  advertisingAccountAccessModel,
  advertisingAccountModel,
  advertisingAdModel,
  advertisingAuthorizationDiscoveryModel,
  advertisingSyncStateModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}

type ScriptedRead = {
  outcome: "complete" | "partial"
  campaigns: InventoryCampaignRow[]
  adSets: InventoryAdSetRow[]
  ads: InventoryAdRow[]
  unreadFields: InventoryUnreadFields
}

const script = vi.hoisted(() => ({
  nextRead: null as unknown,
  nextAccountsRead: null as unknown,
}))

vi.mock("../../src/ads-sync/enabled-networks", () => ({
  isNetworkSyncEnabledForWorkspace: () => Promise.resolve(true),
  resolveSyncCredentials: () => Promise.resolve(new Map([["meta", "app"]])),
}))
vi.mock("../../src/ads-sync/planning", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/ads-sync/planning")>()),
  getCurrentCadence: () => Promise.resolve(60),
  planNetworkCadences: (input: { accounts: { id: string }[] }) =>
    Promise.resolve(new Map(input.accounts.map((account) => [account.id, 60]))),
}))
vi.mock("../../src/ads-sync/adapters", () => {
  const readInventory = () => Promise.resolve(script.nextRead)
  const readAccounts = () => Promise.resolve(script.nextAccountsRead)
  return {
    ADS_INVENTORY_ADAPTERS: {
      meta: { readInventory, readAccounts },
      google: { readInventory, readAccounts },
      tiktok: { readInventory, readAccounts },
    },
  }
})

const { runInventory } = await import("../../src/ads-sync/inventory-run")
const { discoverWorkspace } = await import("../../src/ads-sync/discovery")
const { checkAccountHealth, scanAdsAttentionHealth } = await import(
  "../../src/ads-attention/scanner"
)
const {
  CHANGE_APPLY_BATCH_SIZE,
  applyPendingChangesBatch,
  drainPendingChanges,
  recordObjectChanges,
  writeSubjectVerdicts,
} = await import("../../src/ads-attention/writer")

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

const createdWorkspaces: { workspaceId: string; ownerId: string }[] = []

async function seedWorkspace(): Promise<string> {
  const suffix = crypto.randomUUID()
  const [owner] = await db
    .insert(userModel)
    .values({ email: `ads-attention-b-${suffix}@example.test` })
    .returning({ id: userModel.id })
  const [workspace] = await db
    .insert(workspaceModel)
    .values({ name: `ads-attention-b-${suffix}`, ownerId: owner?.id ?? "" })
    .returning({ id: workspaceModel.id })
  const seeded = { workspaceId: workspace?.id ?? "", ownerId: owner?.id ?? "" }
  createdWorkspaces.push(seeded)
  return seeded.workspaceId
}

type SeededAccount = {
  workspaceId: string
  accountId: string
  key: AdsAttentionAccountKey
}

async function seedAccount(input: {
  workspaceId: string
  network?: AdvertisingNetwork
  accountKey?: string
  accessStatus?: AdvertisingAccessStatus
  accessErrorCategory?: AdvertisingSyncErrorCategory
  hasSyncState?: boolean
}): Promise<SeededAccount> {
  const network = input.network ?? "meta"
  const accountKey = input.accountKey ?? `act_${crypto.randomUUID()}`
  const [account] = await db
    .insert(advertisingAccountModel)
    .values({
      workspaceId: input.workspaceId,
      network,
      accountKey,
      providerStatus: "1",
      lastSeenAt: new Date(),
    })
    .returning({ id: advertisingAccountModel.id })
  const accountId = account?.id ?? ""
  await db.insert(advertisingAccountAccessModel).values({
    workspaceId: input.workspaceId,
    advertisingAccountId: accountId,
    authorizationKind: "facebookAdsWorkspace",
    authorizationId: "auth-1",
    status: input.accessStatus ?? "active",
    lastErrorCategory: input.accessErrorCategory ?? null,
  })
  if (input.hasSyncState ?? true) {
    await db.insert(advertisingSyncStateModel).values({
      workspaceId: input.workspaceId,
      advertisingAccountId: accountId,
      kind: "inventory",
      cadenceMinutes: 60,
      nextSyncAt: new Date(Date.now() + 30 * MINUTE_MS),
    })
  }
  return {
    workspaceId: input.workspaceId,
    accountId,
    key: { workspaceId: input.workspaceId, network, adAccountKey: accountKey },
  }
}

const entity = (
  key: string,
  overrides: Partial<InventoryEntityRow> = {},
): InventoryEntityRow => ({
  key,
  name: null,
  configuredStatus: "ACTIVE",
  effectiveStatus: "ACTIVE",
  status: "active",
  providerStatus: null,
  statusReasons: [],
  reviewStatus: null,
  dailyBudget: null,
  lifetimeBudget: null,
  spendCap: null,
  budgetCurrency: null,
  startAt: null,
  endAt: null,
  ...overrides,
})

const campaign = (key = "c1"): InventoryCampaignRow => ({
  ...entity(key),
  objective: null,
  bidStrategy: null,
  budgetKey: null,
  isBudgetShared: null,
  budgetReferenceCount: null,
})
const adSet = (key = "s1", campaignKey = "c1"): InventoryAdSetRow => ({
  ...entity(key),
  campaignKey,
  bidStrategy: null,
  bidAmount: null,
})
const ad = (
  key: string,
  effectiveStatus: string | null = "ACTIVE",
  adSetKey = "s1",
): InventoryAdRow => ({
  ...entity(key, {
    effectiveStatus,
    status: effectiveStatus === "DISAPPROVED" ? "rejected" : "active",
  }),
  campaignKey: "c1",
  adSetKey,
  creativeKey: null,
  aliasKeys: [],
})

const readOf = (
  ads: InventoryAdRow[],
  outcome: ScriptedRead["outcome"] = "complete",
): ScriptedRead => ({
  outcome,
  campaigns: [campaign()],
  adSets: [adSet()],
  ads,
  unreadFields: { campaign: [], adSet: [] },
})

/** One full inventory run of the account (queued by a manual request), reading `read`. */
async function runPass(account: SeededAccount, read: ScriptedRead) {
  script.nextRead = read
  const requested = await advertisingSyncRepository.requestPass({
    workspaceId: account.workspaceId,
    advertisingAccountId: account.accountId,
    requestedBy: null,
    now: new Date(),
    cooldownMs: 0,
    queueExpiresAt: new Date(Date.now() + 10 * MINUTE_MS),
  })
  if (requested.kind !== "queued" && requested.kind !== "joined") {
    throw new Error(`pass not queued: ${requested.kind}`)
  }
  expect(
    await runInventory({
      workspaceId: account.workspaceId,
      advertisingAccountId: account.accountId,
      queueToken: requested.queueToken,
    }),
  ).toBe(true)
}

const openItemsOf = async (key: AdsAttentionAccountKey) =>
  (
    await db
      .select()
      .from(adsAttentionItemModel)
      .where(
        and(
          eq(adsAttentionItemModel.workspaceId, key.workspaceId),
          eq(adsAttentionItemModel.adAccountKey, key.adAccountKey),
          eq(adsAttentionItemModel.state, "open"),
        ),
      )
  )
    .map((item) => `${item.subjectKey}:${item.kind}`)
    .sort()

const eventsOf = async (key: AdsAttentionAccountKey) =>
  (
    await db
      .select()
      .from(adsAttentionEventModel)
      .where(
        and(
          eq(adsAttentionEventModel.workspaceId, key.workspaceId),
          eq(adsAttentionEventModel.adAccountKey, key.adAccountKey),
        ),
      )
      .orderBy(adsAttentionEventModel.itemRevision)
  ).map((event) => `${event.transition}:${event.subjectKey}:${event.kind}`)

const pendingChangeCountOf = async (key: AdsAttentionAccountKey) =>
  (
    await db
      .select({ id: adsAttentionChangeModel.id })
      .from(adsAttentionChangeModel)
      .where(
        and(
          eq(adsAttentionChangeModel.workspaceId, key.workspaceId),
          eq(adsAttentionChangeModel.adAccountKey, key.adAccountKey),
        ),
      )
  ).length

/** A listed account as the Meta adapter returns it, read through the workspace's one authorization. */
const listedAccount = (accountKey: string, providerStatus: string) => ({
  accountKey,
  name: null,
  currency: "USD",
  timezone: "UTC",
  status: "active",
  providerStatus,
  selected: true,
  access: [
    {
      authorizationKind: "facebookAdsWorkspace",
      authorizationId: "auth-1",
      loginCustomerId: null,
    },
  ],
})

/**
 * One run of the PRODUCTION discovery of the workspace (`discoverWorkspace`,
 * claim, batches, gates, completion) over a scripted listing.
 */
async function discoverListing(
  workspaceId: string,
  accounts: ReturnType<typeof listedAccount>[],
) {
  script.nextAccountsRead = {
    accounts,
    isComplete: true,
    verifiedAuthorizations: [{ kind: "facebookAdsWorkspace", id: "auth-1" }],
    lostAuthorizations: [],
    failure: null,
  }
  const token = crypto.randomUUID()
  await db
    .insert(advertisingAuthorizationDiscoveryModel)
    .values({
      workspaceId,
      network: "meta",
      authorizationKind: "facebookAdsWorkspace",
      authorizationId: "auth-1",
      status: "queued",
      claimToken: token,
    })
    .onConflictDoUpdate({
      target: [
        advertisingAuthorizationDiscoveryModel.workspaceId,
        advertisingAuthorizationDiscoveryModel.authorizationKind,
        advertisingAuthorizationDiscoveryModel.authorizationId,
      ],
      set: { status: "queued", claimToken: token },
    })
  expect(await discoverWorkspace({ workspaceId, token })).toBe(true)
}

/** Discovery of one seeded account with this Meta `account_status`. */
const discover = (account: SeededAccount, providerStatus: string) =>
  discoverListing(account.workspaceId, [
    listedAccount(account.key.adAccountKey, providerStatus),
  ])

const updateSyncState = (
  accountId: string,
  values: Partial<typeof advertisingSyncStateModel.$inferInsert>,
) =>
  db
    .update(advertisingSyncStateModel)
    .set(values)
    .where(eq(advertisingSyncStateModel.advertisingAccountId, accountId))

const findSyncState = async (accountId: string) =>
  (
    await db
      .select()
      .from(advertisingSyncStateModel)
      .where(eq(advertisingSyncStateModel.advertisingAccountId, accountId))
  )[0]

const ACCOUNT_SUBJECT = "account"

/** The network proved the account gone a day ago: what the deletion job selects. */
const markAccountDeleted = (accountId: string) =>
  db
    .update(advertisingAccountModel)
    .set({
      lifecycle: "deleted",
      tombstonedAt: new Date(Date.now() - 24 * HOUR_MS),
    })
    .where(eq(advertisingAccountModel.id, accountId))

const findHealthCheckDueAt = async (key: AdsAttentionAccountKey) =>
  (
    await db
      .select({ healthCheckDueAt: adsAttentionAccountModel.healthCheckDueAt })
      .from(adsAttentionAccountModel)
      .where(
        and(
          eq(adsAttentionAccountModel.workspaceId, key.workspaceId),
          eq(adsAttentionAccountModel.adAccountKey, key.adAccountKey),
        ),
      )
  )[0]?.healthCheckDueAt

beforeEach(() => {
  script.nextRead = null
})

afterEach(async () => {
  for (const { workspaceId, ownerId } of createdWorkspaces.splice(0)) {
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, ownerId))
  }
})

describe.skipIf(!realDatabaseUrl())("ads attention, design B", () => {
  describe("the inventory run computes object kinds for the pass it wrote", () => {
    test("a disapproved ad opens once; the same pass again adds no event; approved again it resolves", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      await runPass(account, readOf([ad("a1", "DISAPPROVED"), ad("a2")]))
      expect(await openItemsOf(account.key)).toEqual(["ad:a1:rejected"])
      await runPass(account, readOf([ad("a1", "DISAPPROVED"), ad("a2")]))
      await runPass(account, readOf([ad("a1"), ad("a2")]))
      expect(await openItemsOf(account.key)).toEqual([])
      expect(await eventsOf(account.key)).toEqual([
        "opened:ad:a1:rejected",
        "resolved:ad:a1:rejected",
      ])
      expect(await pendingChangeCountOf(account.key)).toBe(0)
    })

    test("a cut pass opens what it saw but resolves nothing by absence and never clears billing", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      await runPass(
        account,
        readOf([ad("a1", "DISAPPROVED"), ad("a2", "PENDING_BILLING_INFO")]),
      )
      expect(await openItemsOf(account.key)).toEqual([
        "account:billingWarning",
        "ad:a1:rejected",
      ])
      await runPass(account, readOf([ad("a3", "DISAPPROVED")], "partial"))
      expect(await openItemsOf(account.key)).toEqual([
        "account:billingWarning",
        "ad:a1:rejected",
        "ad:a3:rejected",
      ])
    })

    test("an ad that was held for billing and now has an unknown status is not recovery", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      await discover(account, "1")
      await runPass(account, readOf([ad("a1", "PENDING_BILLING_INFO")]))
      expect(await openItemsOf(account.key)).toEqual(["account:billingWarning"])
      await runPass(account, readOf([ad("a1", "SOMETHING_NEW")]))
      expect(await openItemsOf(account.key)).toEqual(["account:billingWarning"])
      await runPass(account, readOf([ad("a1", "ACTIVE")]))
      expect(await openItemsOf(account.key)).toEqual([])
    })

    test("an ad the pass could not store (unknown ad set) gets no verdict and leaves billing unknown", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      await discover(account, "1")
      await runPass(account, readOf([ad("a1", "PENDING_BILLING_INFO")]))
      await runPass(
        account,
        readOf([
          ad("a1", "ACTIVE", "missing-set"),
          ad("a2", "DISAPPROVED", "missing-set"),
        ]),
      )
      expect(await openItemsOf(account.key)).toEqual(["account:billingWarning"])
    })

    test("an object that disappears resolves only when tombstoned (two complete misses 24 h apart)", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      await runPass(account, readOf([ad("a1", "DISAPPROVED"), ad("a2")]))
      await runPass(account, readOf([ad("a2")]))
      expect(await openItemsOf(account.key)).toEqual(["ad:a1:rejected"])
      await db
        .update(advertisingAdModel)
        .set({ firstMissedAt: new Date(Date.now() - 25 * HOUR_MS) })
        .where(eq(advertisingAdModel.adKey, "a1"))
      await runPass(account, readOf([ad("a2")]))
      expect(await openItemsOf(account.key)).toEqual([])
      expect(await eventsOf(account.key)).toEqual([
        "opened:ad:a1:rejected",
        "resolved:ad:a1:rejected",
      ])
    })

    test("a failure after the changes were written rolls the whole write back; a retry applies it", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      const verdicts = [
        {
          subjectKey: "ad:a1",
          kind: "rejected" as const,
          verdict: { state: "failing" as const, reasonCode: "DISAPPROVED" },
        },
      ]
      await expect(
        db.transaction(async (tx) => {
          await adsAttentionGateRepository.lockAccountGates([account.key], tx)
          await recordObjectChanges(tx, account.key, verdicts, new Date())
          throw new Error("worker died")
        }),
      ).rejects.toThrow("worker died")
      expect(await pendingChangeCountOf(account.key)).toBe(0)
      await db.transaction(async (tx) => {
        await adsAttentionGateRepository.lockAccountGates([account.key], tx)
        await recordObjectChanges(tx, account.key, verdicts, new Date())
      })
      await drainPendingChanges(account.key, Date.now() + 10_000)
      expect(await openItemsOf(account.key)).toEqual(["ad:a1:rejected"])
    })
  })

  describe("billing has two contributions", () => {
    test("discovery failing then inventory healthy stays open; both healthy resolves", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      await discover(account, "3")
      expect(await openItemsOf(account.key)).toEqual(["account:billingWarning"])
      await runPass(account, readOf([ad("a1")]))
      expect(await openItemsOf(account.key)).toEqual(["account:billingWarning"])
      await discover(account, "1")
      expect(await openItemsOf(account.key)).toEqual([])
    })

    test("inventory failing then discovery healthy stays open; neither writer clears the other's share", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      await runPass(account, readOf([ad("a1", "PENDING_BILLING_INFO")]))
      await discover(account, "1")
      expect(await openItemsOf(account.key)).toEqual(["account:billingWarning"])
      await runPass(account, readOf([ad("a1")]))
      expect(await openItemsOf(account.key)).toEqual([])
      expect(await eventsOf(account.key)).toEqual([
        "opened:account:billingWarning",
        "resolved:account:billingWarning",
      ])
    })

    test("discovery opens and resolves accountUnavailable from the account's own status", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      await discover(account, "2")
      expect(await openItemsOf(account.key)).toEqual([
        "account:accountUnavailable",
      ])
      await discover(account, "201")
      expect(await openItemsOf(account.key)).toEqual([
        "account:accountUnavailable",
      ])
      await discover(account, "1")
      expect(await openItemsOf(account.key)).toEqual([])
    })
  })

  describe("a large account is applied in bounded transactions", () => {
    test("5,000 rejected ads become waiting changes in the pass, applied 200 per transaction in revision order", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      const verdicts = Array.from({ length: 5000 }, (_, index) => ({
        subjectKey: `ad:${index}`,
        kind: "rejected" as const,
        verdict: { state: "failing" as const, reasonCode: "DISAPPROVED" },
      }))
      await db.transaction(async (tx) => {
        await adsAttentionGateRepository.lockAccountGates([account.key], tx)
        expect(
          await recordObjectChanges(tx, account.key, verdicts, new Date()),
        ).toBe(5000)
      })
      expect(await openItemsOf(account.key)).toHaveLength(0)
      const application = await applyPendingChangesBatch(account.key)
      const appliedCount = application?.appliedCount ?? 0
      expect(appliedCount).toBeGreaterThan(0)
      expect(appliedCount).toBeLessThanOrEqual(CHANGE_APPLY_BATCH_SIZE)
      expect(application?.hasMore).toBe(true)
      expect(await openItemsOf(account.key)).toHaveLength(appliedCount)
      expect(await pendingChangeCountOf(account.key)).toBe(5000 - appliedCount)
      expect(await drainPendingChanges(account.key, Date.now() + 120_000)).toBe(
        true,
      )
      expect(await openItemsOf(account.key)).toHaveLength(5000)
      expect(await eventsOf(account.key)).toHaveLength(5000)
    }, 180_000)

    test("a full run over 2,000 disapproved ads ends with every item open and nothing waiting", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      await runPass(
        account,
        readOf(
          Array.from({ length: 2000 }, (_, index) =>
            ad(`a${index}`, "DISAPPROVED"),
          ),
        ),
      )
      expect(await openItemsOf(account.key)).toHaveLength(2000)
      expect(await pendingChangeCountOf(account.key)).toBe(0)
    }, 180_000)
  })

  describe("the health scanner checks sync health from durable due work", () => {
    test("a dead worker: the scheduler requeues the stalled run, the evidence survives, the scanner opens syncFailing; a pass that reads the account resolves it", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      const now = new Date()
      await updateSyncState(account.accountId, {
        status: "running",
        claimToken: "dead-worker",
        lastHeartbeatAt: new Date(now.getTime() - 20 * MINUTE_MS),
      })
      const queued = await advertisingSyncRepository.queueDue({
        batchSize: 1000,
        now,
        queuedUntil: new Date(now.getTime() + 10 * MINUTE_MS),
        stalledBefore: new Date(now.getTime() - 15 * MINUTE_MS),
      })
      expect(queued.map((pass) => pass.advertisingAccountId)).toContain(
        account.accountId,
      )
      expect(await findSyncState(account.accountId)).toMatchObject({
        status: "queued",
        failureReasonCode: "stalled",
      })
      await scanAdsAttentionHealth(now)
      expect(await openItemsOf(account.key)).toEqual(["account:syncFailing"])
      const [queuedPass] = queued.filter(
        (pass) => pass.advertisingAccountId === account.accountId,
      )
      script.nextRead = readOf([ad("a1")])
      await runInventory({
        workspaceId: account.workspaceId,
        advertisingAccountId: account.accountId,
        queueToken: queuedPass?.queueToken ?? "",
      })
      await scanAdsAttentionHealth(new Date(Date.now() + 1000))
      expect(await openItemsOf(account.key)).toEqual([])
      expect(await eventsOf(account.key)).toEqual([
        "opened:account:syncFailing",
        "resolved:account:syncFailing",
      ])
    })

    test("work queued six hours ago is stranded although the scheduler keeps renewing its queue deadline", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      const queuedSince = new Date(Date.now() - 6 * HOUR_MS)
      await updateSyncState(account.accountId, {
        status: "queued",
        queueToken: "lost-job",
        queuedSince,
        queueExpiresAt: new Date(Date.now() - MINUTE_MS),
      })
      for (const round of [0, 1]) {
        const now = new Date(Date.now() + round * 11 * MINUTE_MS)
        await advertisingSyncRepository.queueDue({
          batchSize: 1000,
          now,
          queuedUntil: new Date(now.getTime() + 10 * MINUTE_MS),
          stalledBefore: new Date(now.getTime() - 15 * MINUTE_MS),
        })
      }
      expect((await findSyncState(account.accountId))?.queuedSince).toEqual(
        queuedSince,
      )
      await scanAdsAttentionHealth(new Date(Date.now() + 30 * MINUTE_MS))
      expect(await openItemsOf(account.key)).toEqual(["account:syncFailing"])
    })

    test("a queued row from before the column existed gets its queue start once, on its first redrive", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      await updateSyncState(account.accountId, {
        status: "queued",
        queueToken: "old-row",
        queuedSince: null,
        queueExpiresAt: new Date(Date.now() - MINUTE_MS),
      })
      const firstRedrive = new Date()
      await advertisingSyncRepository.queueDue({
        batchSize: 1000,
        now: firstRedrive,
        queuedUntil: new Date(Date.now() - 1),
        stalledBefore: new Date(0),
      })
      await advertisingSyncRepository.queueDue({
        batchSize: 1000,
        now: new Date(firstRedrive.getTime() + MINUTE_MS),
        queuedUntil: new Date(Date.now() + 10 * MINUTE_MS),
        stalledBefore: new Date(0),
      })
      expect((await findSyncState(account.accountId))?.queuedSince).toEqual(
        firstRedrive,
      )
    })

    test("reconnect needs no sync-state row: a lost path that must be reconnected opens it, an active path again resolves it", async () => {
      const account = await seedAccount({
        workspaceId: await seedWorkspace(),
        accessStatus: "lost",
        accessErrorCategory: "reconnectRequired",
        hasSyncState: false,
      })
      await db.transaction(async (tx) => {
        await adsAttentionGateRepository.lockAccountGates([account.key], tx)
        await adsAttentionRepository.markHealthCheckDue(
          [account.key],
          new Date(),
          tx,
        )
      })
      await scanAdsAttentionHealth(new Date(Date.now() + 1000))
      expect(await openItemsOf(account.key)).toEqual(["account:reconnect"])
      await db.transaction(async (tx) => {
        await adsAttentionGateRepository.lockAccountGates([account.key], tx)
        await tx
          .update(advertisingAccountAccessModel)
          .set({ status: "active", lastErrorCategory: null })
          .where(
            eq(
              advertisingAccountAccessModel.advertisingAccountId,
              account.accountId,
            ),
          )
        await adsAttentionRepository.markHealthCheckDue(
          [account.key],
          new Date(),
          tx,
        )
      })
      await scanAdsAttentionHealth(new Date(Date.now() + 1000))
      expect(await openItemsOf(account.key)).toEqual([])
    })

    test("a failed pass marks health due in its settlement: syncFailing opens without waiting for a schedule", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      script.nextRead = {
        outcome: "failed",
        failure: { category: "transient" },
      }
      const requested = await advertisingSyncRepository.requestPass({
        workspaceId: account.workspaceId,
        advertisingAccountId: account.accountId,
        requestedBy: null,
        now: new Date(),
        cooldownMs: 0,
        queueExpiresAt: new Date(Date.now() + 10 * MINUTE_MS),
      })
      await runInventory({
        workspaceId: account.workspaceId,
        advertisingAccountId: account.accountId,
        queueToken: requested.kind === "queued" ? requested.queueToken : "",
      })
      await scanAdsAttentionHealth(new Date(Date.now() + 1000))
      expect(await openItemsOf(account.key)).toEqual(["account:syncFailing"])
    })
  })

  describe("deletion and recreation go through the gate", () => {
    test("deleting an account drains its changes and resolves its items; the same key created again starts clean", async () => {
      const workspaceId = await seedWorkspace()
      const account = await seedAccount({ workspaceId })
      await runPass(account, readOf([ad("a1", "DISAPPROVED")]))
      await db.transaction(async (tx) => {
        await adsAttentionGateRepository.lockAccountGates([account.key], tx)
        await recordObjectChanges(
          tx,
          account.key,
          [
            {
              subjectKey: "ad:a9",
              kind: "rejected",
              verdict: { state: "failing", reasonCode: "DISAPPROVED" },
            },
          ],
          new Date(),
        )
      })
      await markAccountDeleted(account.accountId)
      let isGone = false
      for (let slice = 0; slice < 20 && !isGone; slice += 1) {
        isGone = (
          await advertisingSyncRepository.deleteAccountSlice({
            workspaceId,
            advertisingAccountId: account.accountId,
            limit: 50,
            now: new Date(),
            tombstonedBefore: new Date(),
            isAttentionEnabled: true,
          })
        ).gone
      }
      expect(isGone).toBe(true)
      expect(await pendingChangeCountOf(account.key)).toBe(0)
      expect(await openItemsOf(account.key)).toEqual([])
      expect(await eventsOf(account.key)).toEqual([
        "opened:ad:a1:rejected",
        "resolved:ad:a1:rejected",
      ])
      await advertisingInventoryRepository.upsertSeenAccounts({
        workspaceId,
        network: "meta",
        generation: 1,
        now: new Date(),
        accounts: [
          {
            accountKey: account.key.adAccountKey,
            name: null,
            currency: null,
            timezone: null,
            status: "active",
            providerStatus: "1",
            lifecycle: "active",
          },
        ],
      })
      await applyPendingChangesBatch(account.key)
      expect(await openItemsOf(account.key)).toEqual([])
    })

    test("a deletion slice never waits for a writer: while the gate is held it removes nothing", async () => {
      const workspaceId = await seedWorkspace()
      const account = await seedAccount({ workspaceId })
      const holding = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const holder = db.transaction(async (tx) => {
        await adsAttentionGateRepository.lockAccountGates([account.key], tx)
        holding.resolve()
        await release.promise
      })
      await holding.promise
      expect(
        await advertisingSyncRepository.deleteAccountSlice({
          workspaceId,
          advertisingAccountId: account.accountId,
          limit: 50,
          now: new Date(),
          tombstonedBefore: new Date(),
          isAttentionEnabled: true,
        }),
      ).toEqual({ gone: false, deleted: 0, isEligible: true })
      release.resolve()
      await holder
      expect(await findSyncState(account.accountId)).toBeDefined()
    })
  })

  describe("the gate under concurrency", () => {
    test("a writer holding the gate AND the attention row (as a real writer does): the health scanner neither waits nor fails, and checks the account once free", async () => {
      const account = await seedAccount({
        workspaceId: await seedWorkspace(),
        accessStatus: "lost",
        accessErrorCategory: "reconnectRequired",
      })
      await db.transaction(async (tx) => {
        await adsAttentionGateRepository.lockAccountGates([account.key], tx)
        await adsAttentionRepository.markHealthCheckDue(
          [account.key],
          new Date(Date.now() - 1000),
          tx,
        )
      })
      const holding = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const holder = db.transaction(async (tx) => {
        await adsAttentionGateRepository.lockAccountGates([account.key], tx)
        await adsAttentionRepository.markHealthCheckDue(
          [account.key],
          new Date(Date.now() - 1000),
          tx,
        )
        holding.resolve()
        await release.promise
      })
      await holding.promise
      const scanStartedAt = Date.now()
      const busyCounts = await scanAdsAttentionHealth(new Date())
      expect(Date.now() - scanStartedAt).toBeLessThan(5000)
      expect(busyCounts.deferred).toBeGreaterThanOrEqual(1)
      expect(busyCounts.failed).toBe(0)
      expect(await openItemsOf(account.key)).toEqual([])
      release.resolve()
      await holder
      const counts = await scanAdsAttentionHealth(
        new Date(Date.now() + 2 * MINUTE_MS),
      )
      expect(counts.failed).toBe(0)
      expect(await openItemsOf(account.key)).toEqual(["account:reconnect"])
    })

    test("production discovery (two accounts listed in reverse key order), a report stamp, an inventory run, the health scanner and retention at once never deadlock", async () => {
      const workspaceId = await seedWorkspace()
      const first = await seedAccount({ workspaceId, accountKey: "act_a" })
      const second = await seedAccount({ workspaceId, accountKey: "act_b" })
      for (let round = 0; round < 5; round += 1) {
        script.nextRead = readOf([ad(`r${round}`, "DISAPPROVED")])
        const requested = await advertisingSyncRepository.requestPass({
          workspaceId,
          advertisingAccountId: second.accountId,
          requestedBy: null,
          now: new Date(),
          cooldownMs: 0,
          queueExpiresAt: new Date(Date.now() + 10 * MINUTE_MS),
        })
        const results = await Promise.allSettled([
          discoverListing(workspaceId, [
            listedAccount("act_b", round % 2 ? "1" : "2"),
            listedAccount("act_a", round % 2 ? "2" : "1"),
          ]),
          advertisingInventoryRepository.stampReportRequestedAt({
            workspaceId,
            network: "meta",
            now: new Date(),
            debounceMs: 0,
          }),
          runInventory({
            workspaceId,
            advertisingAccountId: second.accountId,
            queueToken:
              requested.kind === "queued" ? requested.queueToken : "none",
          }),
          scanAdsAttentionHealth(new Date()),
          adsAttentionRepository.deleteResolvedBefore(new Date(), 100),
        ])
        expect(
          results.filter((result) => result.status === "rejected"),
        ).toEqual([])
      }
      // The last round: act_a status 1 (available), act_b status 2 (disabled).
      expect(await openItemsOf(first.key)).toEqual([])
      expect(await openItemsOf(second.key)).toContain(
        "account:accountUnavailable",
      )
    }, 120_000)

    test("two health scanners on the same due account make one transition", async () => {
      const account = await seedAccount({
        workspaceId: await seedWorkspace(),
        accessStatus: "lost",
        accessErrorCategory: "reconnectRequired",
      })
      await db.transaction(async (tx) => {
        await adsAttentionGateRepository.lockAccountGates([account.key], tx)
        await adsAttentionRepository.markHealthCheckDue(
          [account.key],
          new Date(Date.now() - 1000),
          tx,
        )
      })
      const now = new Date()
      await Promise.all([
        scanAdsAttentionHealth(now),
        scanAdsAttentionHealth(now),
      ])
      expect(await eventsOf(account.key)).toEqual(["opened:account:reconnect"])
    })

    test("retention deleting a resolved item while a writer reopens it leaves one open item in a new episode", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      const verdictOf = (state: "failing" | "healthy") => [
        {
          subjectKey: ACCOUNT_SUBJECT,
          kind: "accountUnavailable" as const,
          verdict: state === "failing" ? { state, reasonCode: "2" } : { state },
        },
      ]
      for (const state of ["failing", "healthy"] as const) {
        await db.transaction(async (tx) => {
          await adsAttentionGateRepository.lockAccountGates([account.key], tx)
          await writeSubjectVerdicts(tx, account.key, verdictOf(state), {
            observedAt: new Date(),
            source: "healthScanner",
          })
        })
      }
      await db
        .update(adsAttentionItemModel)
        .set({ resolvedAt: new Date(Date.now() - 40 * 24 * HOUR_MS) })
        .where(eq(adsAttentionItemModel.adAccountKey, account.key.adAccountKey))
      await Promise.all([
        adsAttentionRepository.deleteResolvedBefore(new Date(), 100),
        db.transaction(async (tx) => {
          await adsAttentionGateRepository.lockAccountGates([account.key], tx)
          await writeSubjectVerdicts(tx, account.key, verdictOf("failing"), {
            observedAt: new Date(),
            source: "healthScanner",
          })
        }),
      ])
      expect(await openItemsOf(account.key)).toEqual([
        "account:accountUnavailable",
      ])
      const openedEvents = (await eventsOf(account.key)).filter((event) =>
        event.startsWith("opened"),
      )
      expect(openedEvents).toHaveLength(2)
    })
  })

  describe("the review of the account gate design (regressions)", () => {
    test("discovering an existing account again commits (one health row per account, never the same row twice in one upsert)", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      await discover(account, "2")
      await discover(account, "2")
      expect(await openItemsOf(account.key)).toEqual([
        "account:accountUnavailable",
      ])
    })

    test("production discovery of 450 accounts writes every one, in bounded batches", async () => {
      const workspaceId = await seedWorkspace()
      await discoverListing(
        workspaceId,
        Array.from({ length: 450 }, (_, index) =>
          listedAccount(`act_${String(index).padStart(3, "0")}`, "2"),
        ),
      )
      const accounts = await advertisingInventoryRepository.listAccounts({
        workspaceId,
      })
      expect(accounts).toHaveLength(450)
      const openItems = await db
        .select({ id: adsAttentionItemModel.id })
        .from(adsAttentionItemModel)
        .where(eq(adsAttentionItemModel.workspaceId, workspaceId))
      expect(openItems).toHaveLength(450)
    }, 120_000)

    test("a held ad that a complete pass no longer lists keeps billing open until it is tombstoned", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      await discover(account, "1")
      await runPass(
        account,
        readOf([ad("a1", "PENDING_BILLING_INFO"), ad("a2")]),
      )
      await runPass(account, readOf([ad("a2")]))
      expect(await openItemsOf(account.key)).toEqual(["account:billingWarning"])
      await db
        .update(advertisingAdModel)
        .set({ firstMissedAt: new Date(Date.now() - 25 * HOUR_MS) })
        .where(eq(advertisingAdModel.adKey, "a1"))
      await runPass(account, readOf([ad("a2")]))
      expect(await openItemsOf(account.key)).toEqual([])
    })

    test("an ad the network lists but storage skips is never missed or tombstoned, so its alert never resolves by absence", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      await runPass(account, readOf([ad("a1", "DISAPPROVED")]))
      // Two complete passes 25 h apart that list the ad but cannot store it.
      await runPass(account, readOf([ad("a1", "DISAPPROVED", "missing-set")]))
      await db
        .update(advertisingAdModel)
        .set({ firstMissedAt: null })
        .where(eq(advertisingAdModel.adKey, "a1"))
      await runPass(account, readOf([ad("a1", "DISAPPROVED", "missing-set")]))
      const [storedAd] = await db
        .select()
        .from(advertisingAdModel)
        .where(eq(advertisingAdModel.adKey, "a1"))
      expect(storedAd).toMatchObject({
        firstMissedAt: null,
        tombstonedAt: null,
      })
      expect(await openItemsOf(account.key)).toEqual(["ad:a1:rejected"])
    })

    test("changes committed after the scanner's drain keep their wakeup: the check replaces the due time only after rechecking them under the gate", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      await db.transaction(async (tx) => {
        await adsAttentionGateRepository.lockAccountGates([account.key], tx)
        await recordObjectChanges(
          tx,
          account.key,
          [
            {
              subjectKey: "ad:a1",
              kind: "rejected",
              verdict: { state: "failing", reasonCode: "DISAPPROVED" },
            },
          ],
          new Date(),
        )
        await adsAttentionRepository.markHealthCheckDue(
          [account.key],
          new Date(Date.now() - 1000),
          tx,
        )
      })
      const now = new Date()
      expect(
        await checkAccountHealth({
          key: account.key,
          now,
          isSyncEnabled: true,
        }),
      ).toBe("checked")
      const dueAt = await findHealthCheckDueAt(account.key)
      expect(dueAt).not.toBeNull()
      expect(dueAt?.getTime()).toBeLessThanOrEqual(now.getTime() + MINUTE_MS)
    })

    test("a claim marks health due in its own transaction, so the heartbeat deadline replaces the queue's", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      const requested = await advertisingSyncRepository.requestPass({
        workspaceId: account.workspaceId,
        advertisingAccountId: account.accountId,
        requestedBy: null,
        now: new Date(),
        cooldownMs: 0,
        queueExpiresAt: new Date(Date.now() + 10 * MINUTE_MS),
      })
      await adsAttentionRepository.setHealthCheckDueAt(
        account.key,
        new Date(Date.now() + 30 * MINUTE_MS),
        db,
      )
      const claimedAt = new Date()
      await advertisingSyncRepository.claimRun({
        advertisingAccountId: account.accountId,
        queueToken: requested.kind === "queued" ? requested.queueToken : "",
        claimToken: crypto.randomUUID(),
        now: claimedAt,
      })
      expect(await findHealthCheckDueAt(account.key)).toEqual(claimedAt)
    })

    test("recovery is judged by revision: a successful pass whose clock is an hour BEHIND the scanner still resolves syncFailing", async () => {
      const account = await seedAccount({ workspaceId: await seedWorkspace() })
      await updateSyncState(account.accountId, {
        failingSince: new Date(),
        failureReasonCode: "transient",
      })
      await db.transaction(async (tx) => {
        await adsAttentionGateRepository.lockAccountGates([account.key], tx)
        await adsAttentionRepository.markHealthCheckDue(
          [account.key],
          new Date(),
          tx,
        )
      })
      await scanAdsAttentionHealth(new Date())
      expect(await openItemsOf(account.key)).toEqual(["account:syncFailing"])
      const behindClock = new Date(Date.now() - HOUR_MS)
      const requested = await advertisingSyncRepository.requestPass({
        workspaceId: account.workspaceId,
        advertisingAccountId: account.accountId,
        requestedBy: null,
        now: behindClock,
        cooldownMs: 0,
        queueExpiresAt: new Date(Date.now() + 10 * MINUTE_MS),
      })
      const claimToken = crypto.randomUUID()
      const claimed = await advertisingSyncRepository.claimRun({
        advertisingAccountId: account.accountId,
        queueToken: requested.kind === "queued" ? requested.queueToken : "",
        claimToken,
        now: behindClock,
      })
      expect(
        await advertisingSyncRepository.settleRun({
          workspaceId: account.workspaceId,
          advertisingAccountId: account.accountId,
          claimToken,
          generation: claimed?.generation ?? 0,
          now: behindClock,
          outcome: {
            kind: "success",
            objectCount: 0,
            nextSyncAt: new Date(Date.now() + HOUR_MS),
            cadenceMinutes: 60,
          },
          lostAccessCategory: null,
          jobSettlement: null,
        }),
      ).toBe(true)
      await scanAdsAttentionHealth(new Date())
      expect(await openItemsOf(account.key)).toEqual([])
    })

    test("a deleted account that discovery brought back before its slice is not deleted", async () => {
      const workspaceId = await seedWorkspace()
      const account = await seedAccount({ workspaceId })
      await markAccountDeleted(account.accountId)
      const [selected] = await advertisingInventoryRepository
        .listDeletedAccounts({
          before: new Date(),
          limit: 1000,
        })
        .then((accounts) =>
          accounts.filter((row) => row.id === account.accountId),
        )
      expect(selected).toBeDefined()
      await discover(account, "1")
      expect(
        await advertisingSyncRepository.deleteAccountSlice({
          workspaceId,
          advertisingAccountId: account.accountId,
          limit: 50,
          now: new Date(),
          tombstonedBefore: new Date(),
          isAttentionEnabled: true,
        }),
      ).toEqual({ gone: false, deleted: 0, isEligible: false })
      expect(await findSyncState(account.accountId)).toBeDefined()
    })

    test("a report stamp waits briefly for an account a writer holds and stamps it once the writer commits", async () => {
      const workspaceId = await seedWorkspace()
      const busy = await seedAccount({ workspaceId, accountKey: "act_busy" })
      const holding = Promise.withResolvers<void>()
      const holder = db.transaction(async (tx) => {
        await adsAttentionGateRepository.lockAccountGates([busy.key], tx)
        holding.resolve()
        await new Promise((resolve) => setTimeout(resolve, 300))
      })
      await holding.promise
      const stampResult =
        await advertisingInventoryRepository.stampReportRequestedAt({
          workspaceId,
          network: "meta",
          now: new Date(),
          debounceMs: 0,
        })
      await holder
      expect(stampResult.skippedAccountIds).toEqual([])
      const stamped = await advertisingInventoryRepository.findAccount({
        workspaceId,
        id: busy.accountId,
      })
      expect(stamped?.lastReportRequestedAt).not.toBeNull()
    })

    test("a report stamp skips an account a writer holds past its 2 s lock timeout and stamps the others", async () => {
      const workspaceId = await seedWorkspace()
      const busy = await seedAccount({ workspaceId, accountKey: "act_busy" })
      const free = await seedAccount({ workspaceId, accountKey: "act_free" })
      const holding = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const holder = db.transaction(async (tx) => {
        await adsAttentionGateRepository.lockAccountGates([busy.key], tx)
        await tx
          .select({ id: advertisingAccountModel.id })
          .from(advertisingAccountModel)
          .where(eq(advertisingAccountModel.id, busy.accountId))
          .for("update")
        holding.resolve()
        await release.promise
      })
      await holding.promise
      const stampedAt = new Date()
      await advertisingInventoryRepository.stampReportRequestedAt({
        workspaceId,
        network: "meta",
        now: stampedAt,
        debounceMs: 0,
      })
      release.resolve()
      await holder
      const accounts = await advertisingInventoryRepository.listAccounts({
        workspaceId,
      })
      const stampOf = (accountId: string) =>
        accounts.find((row) => row.id === accountId)?.lastReportRequestedAt
      expect(stampOf(free.accountId)).toEqual(stampedAt)
      expect(stampOf(busy.accountId)).toBeNull()
    })

    test("repeated whole-network report stamps reach all 450 accounts (oldest stamp first), and a skipped busy account is stamped on retry", async () => {
      const workspaceId = await seedWorkspace()
      await discoverListing(
        workspaceId,
        Array.from({ length: 450 }, (_, index) =>
          listedAccount(`act_${String(index).padStart(3, "0")}`, "1"),
        ),
      )
      const [busyAccount] = await advertisingInventoryRepository.listAccounts({
        workspaceId,
      })
      const busyKey = {
        workspaceId,
        network: "meta" as const,
        adAccountKey: busyAccount?.accountKey ?? "",
      }
      const holding = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const holder = db.transaction(async (tx) => {
        await adsAttentionGateRepository.lockAccountGates([busyKey], tx)
        holding.resolve()
        await release.promise
      })
      await holding.promise
      const skippedAccountIds: string[] = []
      for (let request = 0; request < 3; request += 1) {
        const stampResult =
          await advertisingInventoryRepository.stampReportRequestedAt({
            workspaceId,
            network: "meta",
            now: new Date(Date.now() + request),
            debounceMs: 0,
          })
        skippedAccountIds.push(...stampResult.skippedAccountIds)
      }
      release.resolve()
      await holder
      expect(skippedAccountIds).toContain(busyAccount?.id)
      const neverStamped = (
        await advertisingInventoryRepository.listAccounts({ workspaceId })
      ).filter((account) => account.lastReportRequestedAt === null)
      expect(neverStamped.map((account) => account.id)).toEqual([
        busyAccount?.id,
      ])
      // The retry (the next read, once the debounce window was released) stamps it first.
      await advertisingInventoryRepository.stampReportRequestedAt({
        workspaceId,
        network: "meta",
        now: new Date(Date.now() + 10),
        debounceMs: 0,
      })
      const retried = await advertisingInventoryRepository.findAccount({
        workspaceId,
        id: busyAccount?.id ?? "",
      })
      expect(retried?.lastReportRequestedAt).not.toBeNull()
    }, 120_000)
  })
})
