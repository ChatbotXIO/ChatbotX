// @vitest-environment node
/**
 * "Needs attention" against a real Postgres, for what PR 2's gap list added on
 * top of design B: the workspace purge fence on every attention write, the
 * kill switch on account deletion, the support evidence on each transition,
 * `paymentBlocker` from a live account read, `reconnect` from the stored
 * connection state, the TikTok connection evidence and the fleet metrics.
 * Commits for real, so every test deletes its workspace afterwards.
 */
import { and, db, eq, sql } from "@chatbotx.io/database/client"
import { ADS_ATTENTION_ACCOUNT_SUBJECT } from "@chatbotx.io/database/partials"
import {
  type AdsAttentionAccountKey,
  adsAttentionGateRepository,
  adsAttentionRepository,
  advertisingInventoryRepository,
  advertisingSyncRepository,
} from "@chatbotx.io/database/repositories"
import {
  adsAttentionAccountModel,
  adsAttentionChangeModel,
  adsAttentionEventModel,
  adsAttentionItemModel,
  advertisingAccountAccessModel,
  advertisingAccountModel,
  advertisingSyncStateModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterEach, describe, expect, test, vi } from "vitest"
import type { AuthorizationState } from "../../src/ads-attention/authorization-state"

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

const connection = vi.hoisted(() => ({
  state: { status: "connected", expiresAt: null } as AuthorizationState,
}))

vi.mock("../../src/ads-sync/enabled-networks", () => ({
  isNetworkSyncEnabledForWorkspace: () => Promise.resolve(true),
  resolveSyncCredentials: () => Promise.resolve(new Map([["meta", "app"]])),
}))
// The stored connection state is read through the real scanner; its readers are unit-tested.
vi.mock("../../src/ads-attention/authorization-state", () => ({
  readAuthorizationStates: (
    _workspaceId: string,
    authorizations: readonly unknown[],
  ) => Promise.resolve(authorizations.map(() => connection.state)),
}))

const { checkAccountHealth } = await import("../../src/ads-attention/scanner")
const { applyPendingChangesBatch, recordObjectChanges, writeSubjectVerdicts } =
  await import("../../src/ads-attention/writer")
const { recordLivePaymentObservation } = await import(
  "../../src/ads-attention/payment-observation"
)

const MINUTE_MS = 60_000
const ADVERTISER = ["ADVERTISE", "ANALYZE"]

const createdWorkspaces: { workspaceId: string; ownerId: string }[] = []

async function seedWorkspace(): Promise<string> {
  const suffix = crypto.randomUUID()
  const [owner] = await db
    .insert(userModel)
    .values({ email: `ads-attention-fence-${suffix}@example.test` })
    .returning({ id: userModel.id })
  const [workspace] = await db
    .insert(workspaceModel)
    .values({ name: `ads-attention-fence-${suffix}`, ownerId: owner?.id ?? "" })
    .returning({ id: workspaceModel.id })
  const seeded = { workspaceId: workspace?.id ?? "", ownerId: owner?.id ?? "" }
  createdWorkspaces.push(seeded)
  return seeded.workspaceId
}

type SeededAccount = {
  accountId: string
  key: AdsAttentionAccountKey
}

async function seedAccount(
  workspaceId: string,
  overrides: Partial<typeof advertisingAccountModel.$inferInsert> = {},
): Promise<SeededAccount> {
  const accountKey = `act_${crypto.randomUUID()}`
  const [account] = await db
    .insert(advertisingAccountModel)
    .values({
      workspaceId,
      network: "meta",
      accountKey,
      providerStatus: "1",
      lastSeenAt: new Date(),
      ...overrides,
    })
    .returning({ id: advertisingAccountModel.id })
  const accountId = account?.id ?? ""
  await db.insert(advertisingAccountAccessModel).values({
    workspaceId,
    advertisingAccountId: accountId,
    authorizationKind: "facebookAdsWorkspace",
    authorizationId: "source-1",
    status: "active",
  })
  await db.insert(advertisingSyncStateModel).values({
    workspaceId,
    advertisingAccountId: accountId,
    kind: "inventory",
    cadenceMinutes: 60,
    nextSyncAt: new Date(Date.now() + 30 * MINUTE_MS),
  })
  return {
    accountId,
    key: { workspaceId, network: "meta", adAccountKey: accountKey },
  }
}

const startPurge = async (workspaceId: string) => {
  await db
    .update(workspaceModel)
    .set({ purgeStartedAt: new Date() })
    .where(eq(workspaceModel.id, workspaceId))
}

const attentionAccountRowsOf = async (key: AdsAttentionAccountKey) =>
  await db
    .select()
    .from(adsAttentionAccountModel)
    .where(
      and(
        eq(adsAttentionAccountModel.workspaceId, key.workspaceId),
        eq(adsAttentionAccountModel.adAccountKey, key.adAccountKey),
      ),
    )

const itemsOf = async (key: AdsAttentionAccountKey) =>
  await db
    .select()
    .from(adsAttentionItemModel)
    .where(
      and(
        eq(adsAttentionItemModel.workspaceId, key.workspaceId),
        eq(adsAttentionItemModel.adAccountKey, key.adAccountKey),
      ),
    )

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
  ).map((event) => ({
    transition: event.transition,
    kind: event.kind,
    reasonCode: event.reasonCode,
    source: event.source,
  }))

/** Opens one account-level item the way a writer does: under the account's gate. */
const openAccountItem = async (
  key: AdsAttentionAccountKey,
  kind: "syncFailing" | "accountUnavailable",
  reasonCode: string,
) => {
  await db.transaction(async (tx) => {
    await adsAttentionGateRepository.lockAccountGates([key], tx)
    await writeSubjectVerdicts(
      tx,
      key,
      [
        {
          subjectKey: ADS_ATTENTION_ACCOUNT_SUBJECT,
          kind,
          verdict: { state: "failing", reasonCode },
        },
      ],
      { observedAt: new Date(), source: "healthScanner" },
    )
  })
}

afterEach(async () => {
  connection.state = { status: "connected", expiresAt: null }
  vi.unstubAllEnvs()
  for (const { workspaceId, ownerId } of createdWorkspaces.splice(0)) {
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, ownerId))
  }
})

describe.skipIf(!realDatabaseUrl())("ads attention, PR 2 gap list", () => {
  describe("the workspace purge fence", () => {
    test("a sync path on a workspace being purged writes its sync state but no attention row", async () => {
      const workspaceId = await seedWorkspace()
      const account = await seedAccount(workspaceId)
      await db
        .update(advertisingSyncStateModel)
        .set({
          status: "queued",
          queueToken: "token-1",
          queuedSince: new Date(),
        })
        .where(
          eq(advertisingSyncStateModel.advertisingAccountId, account.accountId),
        )
      await startPurge(workspaceId)

      const claimed = await advertisingSyncRepository.claimRun({
        advertisingAccountId: account.accountId,
        queueToken: "token-1",
        claimToken: "claim-1",
        now: new Date(),
      })

      expect(claimed).not.toBeNull()
      expect(await attentionAccountRowsOf(account.key)).toEqual([])
    })

    test("the health scanner neither picks nor checks an account of a workspace being purged", async () => {
      const workspaceId = await seedWorkspace()
      const account = await seedAccount(workspaceId)
      const now = new Date()
      await db.transaction(async (tx) => {
        await adsAttentionRepository.markHealthCheckDue([account.key], now, tx)
      })
      await startPurge(workspaceId)

      const dueKeys = await adsAttentionRepository.listDueHealthChecks({
        now,
        limit: 10_000,
      })
      expect(
        dueKeys.some((key) => key.adAccountKey === account.key.adAccountKey),
      ).toBe(false)
      connection.state = { status: "reconnectRequired", expiresAt: null }
      expect(
        await checkAccountHealth({
          key: account.key,
          now,
          isSyncEnabled: true,
        }),
      ).toBe("skipped")
      expect(await itemsOf(account.key)).toEqual([])
    })

    test("waiting inventory changes of a workspace being purged are not applied", async () => {
      const workspaceId = await seedWorkspace()
      const account = await seedAccount(workspaceId)
      await db.transaction(async (tx) => {
        await adsAttentionGateRepository.lockAccountGates([account.key], tx)
        await recordObjectChanges(
          tx,
          account.key,
          [
            {
              subjectKey: "ad:1",
              kind: "rejected",
              verdict: { state: "failing", reasonCode: "DISAPPROVED" },
            },
          ],
          new Date(),
        )
      })
      await startPurge(workspaceId)

      expect(await applyPendingChangesBatch(account.key)).toEqual({
        appliedCount: 0,
        hasMore: false,
      })
      expect(await itemsOf(account.key)).toEqual([])
      const waiting = await db
        .select({ id: adsAttentionChangeModel.id })
        .from(adsAttentionChangeModel)
        .where(eq(adsAttentionChangeModel.workspaceId, workspaceId))
      expect(waiting).toHaveLength(1)
    })
  })

  describe("account deletion and the kill switch", () => {
    test("switched off, a deleted account loses its inventory rows but keeps its row and its open items; on again it goes and its items resolve as deleted", async () => {
      const workspaceId = await seedWorkspace()
      const account = await seedAccount(workspaceId, {
        lifecycle: "deleted",
        tombstonedAt: new Date(Date.now() - 100 * 24 * 60 * MINUTE_MS),
      })
      await openAccountItem(account.key, "accountUnavailable", "101")
      const sliceInput = {
        workspaceId,
        advertisingAccountId: account.accountId,
        limit: 50,
        now: new Date(),
        tombstonedBefore: new Date(),
      }

      expect(
        await advertisingSyncRepository.deleteAccountSlice({
          ...sliceInput,
          isAttentionEnabled: false,
        }),
      ).toMatchObject({ gone: false, isEligible: false })
      const [kept] = await db
        .select({ id: advertisingAccountModel.id })
        .from(advertisingAccountModel)
        .where(eq(advertisingAccountModel.id, account.accountId))
      expect(kept).toBeDefined()
      expect((await itemsOf(account.key)).map((item) => item.state)).toEqual([
        "open",
      ])

      let isGone = false
      for (let slice = 0; slice < 10 && !isGone; slice += 1) {
        isGone = (
          await advertisingSyncRepository.deleteAccountSlice({
            ...sliceInput,
            isAttentionEnabled: true,
          })
        ).gone
      }
      expect(isGone).toBe(true)
      expect(await eventsOf(account.key)).toEqual([
        {
          transition: "opened",
          kind: "accountUnavailable",
          reasonCode: "101",
          source: "healthScanner",
        },
        {
          transition: "resolved",
          kind: "accountUnavailable",
          reasonCode: "101",
          source: "deletion",
        },
      ])
    })
  })

  describe("support evidence on each transition", () => {
    test("an opening keeps its reason and writer; its resolution keeps the reason it ends and the writer that saw it", async () => {
      const workspaceId = await seedWorkspace()
      const account = await seedAccount(workspaceId)
      await openAccountItem(account.key, "syncFailing", "stalled")
      await db.transaction(async (tx) => {
        await adsAttentionGateRepository.lockAccountGates([account.key], tx)
        await writeSubjectVerdicts(
          tx,
          account.key,
          [
            {
              subjectKey: ADS_ATTENTION_ACCOUNT_SUBJECT,
              kind: "syncFailing",
              verdict: { state: "healthy" },
            },
          ],
          { observedAt: new Date(), source: "inventory" },
        )
      })

      expect(await eventsOf(account.key)).toEqual([
        {
          transition: "opened",
          kind: "syncFailing",
          reasonCode: "stalled",
          source: "healthScanner",
        },
        {
          transition: "resolved",
          kind: "syncFailing",
          reasonCode: "stalled",
          source: "inventory",
        },
      ])
    })

    test("the fleet metrics count open items, waiting changes and their age", async () => {
      const workspaceId = await seedWorkspace()
      const account = await seedAccount(workspaceId)
      await openAccountItem(account.key, "syncFailing", "transient")
      await db.transaction(async (tx) => {
        await adsAttentionGateRepository.lockAccountGates([account.key], tx)
        await recordObjectChanges(
          tx,
          account.key,
          [
            {
              subjectKey: "ad:1",
              kind: "rejected",
              verdict: { state: "failing", reasonCode: "DISAPPROVED" },
            },
          ],
          new Date(),
        )
      })
      await db.execute(
        sql`UPDATE "AdsAttentionChange" SET "createdAt" = now() - interval '10 minutes' WHERE "workspaceId" = ${workspaceId}`,
      )

      const metrics = await adsAttentionRepository.getMetrics(new Date())

      expect(metrics.openItems).toBeGreaterThanOrEqual(1)
      expect(metrics.pendingChanges).toBeGreaterThanOrEqual(1)
      expect(metrics.oldestPendingChangeAgeSeconds).toBeGreaterThanOrEqual(590)
    })
  })

  describe("paymentBlocker from a live account read", () => {
    test("opens only on a confirmed missing payment method, ignores an unknown one, resolves on a confirmed present one", async () => {
      const workspaceId = await seedWorkspace()
      const account = await seedAccount(workspaceId)
      const observe = (details: {
        accountStatus?: number
        userTasks?: string[]
        hasPaymentMethod: boolean
      }) =>
        recordLivePaymentObservation({
          workspaceId,
          adAccountId: account.key.adAccountKey,
          details: { accountStatus: 1, ...details },
          now: new Date(),
        })

      // A report-only user: Meta hides `funding_source`, so nothing is known.
      await observe({ userTasks: ["ANALYZE"], hasPaymentMethod: false })
      // A disabled account: Meta leaves `funding_source` out, so nothing is known either.
      await observe({
        accountStatus: 2,
        userTasks: ADVERTISER,
        hasPaymentMethod: false,
      })
      expect(await itemsOf(account.key)).toEqual([])

      await observe({ userTasks: ADVERTISER, hasPaymentMethod: false })
      expect(await itemsOf(account.key)).toMatchObject([
        {
          kind: "paymentBlocker",
          state: "open",
          reasonCode: "noPaymentMethod",
        },
      ])

      await observe({ hasPaymentMethod: true })
      expect((await itemsOf(account.key))[0]?.state).toBe("open")

      await observe({ userTasks: ADVERTISER, hasPaymentMethod: true })
      expect(await eventsOf(account.key)).toEqual([
        {
          transition: "opened",
          kind: "paymentBlocker",
          reasonCode: "noPaymentMethod",
          source: "liveCheck",
        },
        {
          transition: "resolved",
          kind: "paymentBlocker",
          reasonCode: "noPaymentMethod",
          source: "liveCheck",
        },
      ])
    })

    test("an account the inventory does not hold, or a workspace being purged, gets nothing", async () => {
      const workspaceId = await seedWorkspace()
      const missingKey: AdsAttentionAccountKey = {
        workspaceId,
        network: "meta",
        adAccountKey: "act_not_synced",
      }
      await recordLivePaymentObservation({
        workspaceId,
        adAccountId: missingKey.adAccountKey,
        details: {
          accountStatus: 1,
          userTasks: ADVERTISER,
          hasPaymentMethod: false,
        },
        now: new Date(),
      })
      expect(await attentionAccountRowsOf(missingKey)).toEqual([])

      const account = await seedAccount(workspaceId)
      await startPurge(workspaceId)
      await recordLivePaymentObservation({
        workspaceId,
        adAccountId: account.key.adAccountKey,
        details: {
          accountStatus: 1,
          userTasks: ADVERTISER,
          hasPaymentMethod: false,
        },
        now: new Date(),
      })
      expect(await itemsOf(account.key)).toEqual([])
    })
  })

  describe("reconnect from the stored connection state", () => {
    test("the health check opens reconnect when every active path's connection is lapsed, before any sync notices, and resolves it once it is connected again", async () => {
      const workspaceId = await seedWorkspace()
      const account = await seedAccount(workspaceId)
      const markDue = async () => {
        await db.transaction(async (tx) => {
          await adsAttentionRepository.markHealthCheckDue(
            [account.key],
            new Date(),
            tx,
          )
        })
      }
      await markDue()
      connection.state = { status: "reconnectRequired", expiresAt: null }
      expect(
        await checkAccountHealth({
          key: account.key,
          now: new Date(),
          isSyncEnabled: true,
        }),
      ).toBe("checked")
      expect(await itemsOf(account.key)).toMatchObject([
        { kind: "reconnect", state: "open" },
      ])

      await markDue()
      connection.state = { status: "connected", expiresAt: null }
      await checkAccountHealth({
        key: account.key,
        now: new Date(),
        isSyncEnabled: true,
      })
      expect((await itemsOf(account.key))[0]?.state).toBe("resolved")
    })

    test("the TikTok connection evidence: lost for a reconnect with no active path left", async () => {
      const workspaceId = await seedWorkspace()
      const account = await seedAccount(workspaceId, { network: "tiktok" })
      await db
        .update(advertisingAccountAccessModel)
        .set({
          authorizationKind: "tiktokAds",
          authorizationId: "tiktok-row-1",
          status: "lost",
          lastErrorCategory: "reconnectRequired",
        })
        .where(
          eq(
            advertisingAccountAccessModel.advertisingAccountId,
            account.accountId,
          ),
        )

      expect(
        await advertisingInventoryRepository.findAuthorizationAccessEvidence({
          workspaceId,
          authorizationKind: "tiktokAds",
          authorizationId: "tiktok-row-1",
        }),
      ).toEqual({ hasActivePath: false, hasReconnectRequiredPath: true })
    })
  })
})
