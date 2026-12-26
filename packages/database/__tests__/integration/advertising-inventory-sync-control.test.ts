// @vitest-environment node
/**
 * The controls around the ad inventory sync against a real PostgreSQL: the
 * fleet count per effective credential, a rediscovery request (seeding,
 * cooldown, a rerun after a running listing) and the workspace purge fence on
 * every inventory and discovery insert path, with the purge on another
 * connection. Skipped unless `DATABASE_URL` points at a database with the
 * `Advertising*` tables.
 */
import { eq, sql } from "drizzle-orm"
import { describe, expect, test } from "vitest"
import { db } from "../../src/client"
import {
  advertisingDiscoveryRepository,
  advertisingInventoryRepository,
  advertisingSyncRepository,
} from "../../src/repositories/advertising-inventory"
import { integrationTiktokAdsRepository } from "../../src/repositories/integration-tiktok-ads/repository"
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

const seedAccount = async (
  tx: Tx,
  input: { workspaceId: string; credentialId: string; accountKey: string },
) => {
  const [stored] = await advertisingInventoryRepository.upsertSeenAccounts(
    {
      workspaceId: input.workspaceId,
      network: "google",
      generation: 1,
      now: T0,
      credentialId: input.credentialId,
      accounts: [
        {
          accountKey: input.accountKey,
          name: null,
          currency: "USD",
          timezone: "UTC",
          status: "active",
          providerStatus: null,
          lifecycle: "active",
        },
      ],
    },
    tx,
  )
  return stored?.id as string
}

/** A TikTok Ads connection: the simplest discovery source to seed from. */
const seedTiktokConnection = async (tx: Tx, workspaceId: string) => {
  const [integration] = await tx
    .insert(schema.integrationModel)
    .values({ workspaceId, integrationType: "tiktokAds" })
    .returning({ id: schema.integrationModel.id })
  const [connection] = await tx
    .insert(schema.integrationTiktokAdsModel)
    .values({ workspaceId, integrationId: integration?.id as string, auth: {} })
    .returning({ id: schema.integrationTiktokAdsModel.id })
  return connection?.id as string
}

const listDiscoveryRows = (tx: Tx, workspaceId: string) =>
  tx
    .select()
    .from(schema.advertisingAuthorizationDiscoveryModel)
    .where(
      eq(
        schema.advertisingAuthorizationDiscoveryModel.workspaceId,
        workspaceId,
      ),
    )

describe.skipIf(!realDatabaseUrl())("advertising sync controls", () => {
  test("syncing workspaces are counted per effective credential: workspaces on another credential never share its budget", () =>
    withRolledBackTransaction(db, async (tx) => {
      const suffix = String(Date.now())
      const first = await seedOwnerWorkspace(tx, {
        prefix: "ads-cred-a",
        suffix,
      })
      const second = await seedOwnerWorkspace(tx, {
        prefix: "ads-cred-b",
        suffix,
      })
      const third = await seedOwnerWorkspace(tx, {
        prefix: "ads-cred-c",
        suffix,
      })
      const platformCredential = `plat-${suffix}`
      const ownCredential = `own-${suffix}`
      await seedAccount(tx, {
        workspaceId: first.workspaceId,
        credentialId: platformCredential,
        accountKey: "1",
      })
      await seedAccount(tx, {
        workspaceId: first.workspaceId,
        credentialId: platformCredential,
        accountKey: "2",
      })
      await seedAccount(tx, {
        workspaceId: second.workspaceId,
        credentialId: platformCredential,
        accountKey: "3",
      })
      await seedAccount(tx, {
        workspaceId: third.workspaceId,
        credentialId: ownCredential,
        accountKey: "4",
      })
      const counts =
        await advertisingInventoryRepository.countSyncingWorkspacesByCredential(
          { network: "google" },
          tx,
        )
      expect(counts).toEqual(
        expect.arrayContaining([
          { credentialId: platformCredential, count: 2 },
          { credentialId: ownCredential, count: 1 },
        ]),
      )
      expect(
        await advertisingInventoryRepository.countSyncingWorkspaces(
          { network: "google", credentialId: ownCredential },
          tx,
        ),
      ).toBe(1)
    }))

  test("a rediscovery request seeds the new connection, makes the listing due now and refuses a repeat inside its cooldown", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-rediscover",
        suffix: String(Date.now()),
      })
      const connectionId = await seedTiktokConnection(tx, workspaceId)
      const accepted = await advertisingDiscoveryRepository.requestRediscovery(
        { workspaceId, now: T0, cooldownMs: 5 * MINUTE_MS },
        tx,
      )
      expect(accepted).toEqual({ kind: "queued" })
      const [row] = await listDiscoveryRows(tx, workspaceId)
      expect(row).toMatchObject({
        authorizationKind: "tiktokAds",
        authorizationId: connectionId,
        status: "idle",
        lastRequestedAt: T0,
        nextDiscoveryAt: T0,
      })
      expect(
        await advertisingDiscoveryRepository.requestRediscovery(
          { workspaceId, now: at(2), cooldownMs: 5 * MINUTE_MS },
          tx,
        ),
      ).toEqual({ kind: "cooldown", retryAfterSeconds: 180 })
      // A reconnect or a selection change asks without a cooldown.
      expect(
        await advertisingDiscoveryRepository.requestRediscovery(
          { workspaceId, now: at(3), cooldownMs: null },
          tx,
        ),
      ).toEqual({ kind: "queued" })
    }))

  test("a workspace without an ads connection has nothing to rediscover", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-rediscover-none",
        suffix: String(Date.now()),
      })
      expect(
        await advertisingDiscoveryRepository.requestRediscovery(
          { workspaceId, now: T0, cooldownMs: null },
          tx,
        ),
      ).toEqual({ kind: "noConnection" })
    }))

  test("a request that lands while the listing runs makes it run once more as soon as it ends; without one the period holds", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-rediscover-rerun",
        suffix: String(Date.now()),
      })
      await seedTiktokConnection(tx, workspaceId)
      await advertisingDiscoveryRepository.seedMissing(
        { limit: 10, now: T0, workspaceId },
        tx,
      )
      const runListing = async (now: Date) => {
        const [queued] = (
          await advertisingDiscoveryRepository.queueDue({ limit: 500, now }, tx)
        ).filter((entry) => entry.workspaceId === workspaceId)
        const claim = { workspaceId, token: queued?.token as string }
        expect(
          await advertisingDiscoveryRepository.claim({ ...claim, now }, tx),
        ).toBe(true)
        return claim
      }
      const sixHoursLater = at(6 * 60 + 1)
      const firstClaim = await runListing(at(1))
      await advertisingDiscoveryRepository.requestRediscovery(
        { workspaceId, now: at(2), cooldownMs: null },
        tx,
      )
      await advertisingDiscoveryRepository.finish(
        { ...firstClaim, now: at(3), nextDiscoveryAt: sixHoursLater },
        tx,
      )
      const [afterRequest] = await listDiscoveryRows(tx, workspaceId)
      expect(afterRequest?.nextDiscoveryAt).toEqual(at(3))
      const secondClaim = await runListing(at(4))
      await advertisingDiscoveryRepository.finish(
        { ...secondClaim, now: at(5), nextDiscoveryAt: sixHoursLater },
        tx,
      )
      const [afterRun] = await listDiscoveryRows(tx, workspaceId)
      expect(afterRun?.nextDiscoveryAt).toEqual(sixHoursLater)
    }))
})

describe.skipIf(!realDatabaseUrl())(
  "advertising credential and health reads",
  () => {
    test("credential reconciliation computes each workspace's credential from PlatformCredential and moves exactly the accounts that differ", () =>
      withRolledBackTransaction(db, async (tx) => {
        const suffix = String(Date.now())
        const owned = await seedOwnerWorkspace(tx, {
          prefix: "ads-own",
          suffix,
        })
        const other = await seedOwnerWorkspace(tx, {
          prefix: "ads-other",
          suffix,
        })
        const [existingPlatform] = await tx
          .select({ id: schema.platformCredentialModel.id })
          .from(schema.platformCredentialModel)
          .where(
            sql`${schema.platformCredentialModel.userId} IS NULL AND ${schema.platformCredentialModel.type} = 'googleAds'`,
          )
        const platformId =
          existingPlatform?.id ??
          (
            await tx
              .insert(schema.platformCredentialModel)
              .values({ type: "googleAds", publicConfig: {}, value: {} })
              .returning({ id: schema.platformCredentialModel.id })
          )[0]?.id
        const ownAccount = await seedAccount(tx, {
          workspaceId: owned.workspaceId,
          credentialId: platformId as string,
          accountKey: "own-1",
        })
        const otherAccount = await seedAccount(tx, {
          workspaceId: other.workspaceId,
          credentialId: `stale-${suffix}`,
          accountKey: "other-1",
        })
        await advertisingInventoryRepository.ensureSyncStates(
          {
            workspaceId: owned.workspaceId,
            states: [
              {
                advertisingAccountId: ownAccount,
                cadenceMinutes: 60,
                nextSyncAt: T0,
              },
            ],
          },
          tx,
        )
        const credentialOf = async (id: string) =>
          (
            await tx
              .select({
                credentialId: schema.advertisingAccountModel.credentialId,
              })
              .from(schema.advertisingAccountModel)
              .where(eq(schema.advertisingAccountModel.id, id))
          )[0]?.credentialId
        const reconcile = (credentialOwnerId: string | null) =>
          advertisingInventoryRepository.reconcileCredentials(
            {
              network: "google",
              credentialType: "googleAds",
              credentialOwnerId,
              limit: 100,
            },
            tx,
          )

        // The first owner saves an own Google credential: only their workspace moves to it.
        const [ownCredential] = await tx
          .insert(schema.platformCredentialModel)
          .values({
            userId: owned.ownerId,
            type: "googleAds",
            publicConfig: {},
            value: {},
          })
          .returning({ id: schema.platformCredentialModel.id })
        expect(await reconcile(owned.ownerId)).toEqual([
          {
            workspaceId: owned.workspaceId,
            previousCredentialId: platformId,
            credentialId: ownCredential?.id,
            isUnplanned: false,
          },
        ])
        expect(await credentialOf(otherAccount)).toBe(`stale-${suffix}`)

        // The sweep (every workspace) moves an account left on a stale credential to the platform's, and says it has no plan.
        const swept = (await reconcile(null)).filter(
          (row) =>
            row.workspaceId === other.workspaceId ||
            row.workspaceId === owned.workspaceId,
        )
        expect(swept).toEqual([
          {
            workspaceId: other.workspaceId,
            previousCredentialId: `stale-${suffix}`,
            credentialId: platformId,
            isUnplanned: true,
          },
        ])
        expect(await credentialOf(ownAccount)).toBe(ownCredential?.id)

        // The owner switches back to the platform credential: their account follows it; nothing else differs any more.
        await tx
          .update(schema.platformCredentialModel)
          .set({ usePlatformCredential: true })
          .where(eq(schema.platformCredentialModel.id, ownCredential?.id ?? ""))
        await reconcile(owned.ownerId)
        expect(await credentialOf(ownAccount)).toBe(platformId)
        expect(await reconcile(owned.ownerId)).toEqual([])
      }))

    test("a reconciliation batch skips an account another transaction holds, and the next run moves it", async () => {
      const suffix = String(Date.now())
      const { workspaceId, ownerId } = await seedOwnerWorkspace(db, {
        prefix: "ads-reconcile-lock",
        suffix,
      })
      try {
        const [ownCredential] = await db
          .insert(schema.platformCredentialModel)
          .values({
            userId: ownerId,
            type: "googleAds",
            publicConfig: {},
            value: {},
          })
          .returning({ id: schema.platformCredentialModel.id })
        const lockedAccount = await seedAccount(db, {
          workspaceId,
          credentialId: `old-${suffix}`,
          accountKey: "locked",
        })
        const freeAccount = await seedAccount(db, {
          workspaceId,
          credentialId: `old-${suffix}`,
          accountKey: "free",
        })
        const reconcile = () =>
          advertisingInventoryRepository.reconcileCredentials({
            network: "google",
            credentialType: "googleAds",
            credentialOwnerId: ownerId,
            limit: 1000,
          })
        let release: () => void = () => undefined
        const released = new Promise<void>((resolve) => {
          release = resolve
        })
        let markLocked: () => void = () => undefined
        const locked = new Promise<void>((resolve) => {
          markLocked = resolve
        })
        const holder = db.transaction(async (other) => {
          await other.execute(
            sql`SELECT "id" FROM "AdvertisingAccount" WHERE "id" = ${lockedAccount}::bigint FOR UPDATE`,
          )
          markLocked()
          await released
        })
        await locked
        // A short batch (1 of the 1000 asked) while an eligible row is still left: not completion.
        const firstBatch = await reconcile()
        release()
        await holder
        expect(firstBatch).toHaveLength(1)
        const secondBatch = await reconcile()
        expect(secondBatch).toHaveLength(1)
        expect(await reconcile()).toEqual([])
        const rows = await db
          .select({
            id: schema.advertisingAccountModel.id,
            credentialId: schema.advertisingAccountModel.credentialId,
          })
          .from(schema.advertisingAccountModel)
          .where(eq(schema.advertisingAccountModel.workspaceId, workspaceId))
        expect(
          rows.every((row) => row.credentialId === ownCredential?.id),
        ).toBe(true)
        expect(rows.map((row) => row.id).sort()).toEqual(
          [lockedAccount, freeAccount].sort(),
        )
      } finally {
        await db
          .delete(schema.workspaceModel)
          .where(eq(schema.workspaceModel.id, workspaceId))
        await db
          .delete(schema.platformCredentialModel)
          .where(eq(schema.platformCredentialModel.userId, ownerId))
      }
    })

    test("a TikTok advertiser list is stored only while the grant it was read with is still the workspace's", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId } = await seedOwnerWorkspace(tx, {
          prefix: "ads-tiktok-cas",
          suffix: String(Date.now()),
        })
        const connectionId = await seedTiktokConnection(tx, workspaceId)
        await tx
          .update(schema.integrationTiktokAdsModel)
          .set({ auth: { ciphertext: "grant-1" } })
          .where(eq(schema.integrationTiktokAdsModel.id, connectionId))
        const write = (input: {
          connectionId: string
          expectedAuth: unknown
          advertiserId: string
        }) =>
          integrationTiktokAdsRepository.updateAdvertisersOfGrant(
            {
              workspaceId,
              connectionId: input.connectionId,
              expectedAuth: input.expectedAuth,
              advertisers: [{ advertiserId: input.advertiserId, name: "A" }],
            },
            tx,
          )
        const storedAdvertisers = async () =>
          (
            await integrationTiktokAdsRepository.findByWorkspaceId(
              workspaceId,
              tx,
            )
          )?.advertisers.map((entry) => entry.advertiserId)

        expect(
          await write({
            connectionId,
            expectedAuth: { ciphertext: "grant-1" },
            advertiserId: "adv-old",
          }),
        ).toBe(true)
        expect(await storedAdvertisers()).toEqual(["adv-old"])

        // A reconnect replaces the grant in place (same row): the old listing's answer is refused.
        await integrationTiktokAdsRepository.replaceGrantForWorkspace(
          workspaceId,
          {
            auth: { ciphertext: "grant-2" },
            scopes: [],
            advertisers: [{ advertiserId: "adv-new", name: "B" }],
          },
          tx,
        )
        expect(
          await write({
            connectionId,
            expectedAuth: { ciphertext: "grant-1" },
            advertiserId: "adv-stale",
          }),
        ).toBe(false)
        expect(await storedAdvertisers()).toEqual(["adv-new"])

        // A disconnect and connect makes a new row: the old connection id no longer matches, even with the same stored value.
        await integrationTiktokAdsRepository.deleteForWorkspace(workspaceId, tx)
        await integrationTiktokAdsRepository.insertForWorkspace(
          workspaceId,
          {
            auth: { ciphertext: "grant-2" },
            scopes: [],
            advertisers: [{ advertiserId: "adv-newest", name: "C" }],
          },
          tx,
        )
        expect(
          await write({
            connectionId,
            expectedAuth: { ciphertext: "grant-2" },
            advertiserId: "adv-stale",
          }),
        ).toBe(false)
        expect(await storedAdvertisers()).toEqual(["adv-newest"])
      }))

    test("the paged health read walks every account of one network once, in id order, without tombstoned ones", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId } = await seedOwnerWorkspace(tx, {
          prefix: "ads-health-page",
          suffix: String(Date.now()),
        })
        const ids: string[] = []
        for (const key of ["1", "2", "3", "4", "5"]) {
          ids.push(
            await seedAccount(tx, {
              workspaceId,
              credentialId: "c",
              accountKey: key,
            }),
          )
        }
        await tx
          .update(schema.advertisingAccountModel)
          .set({ tombstonedAt: T0 })
          .where(eq(schema.advertisingAccountModel.id, ids[4] ?? ""))
        const seen: string[] = []
        let afterId: string | null = null
        for (let page = 0; page < 5; page += 1) {
          const rows: { id: string }[] =
            await advertisingInventoryRepository.listAccountsForHealthPage(
              { workspaceId, network: "google", afterId, limit: 2 },
              tx,
            )
          seen.push(...rows.slice(0, 2).map((row) => row.id))
          if (rows.length <= 2) {
            break
          }
          afterId = rows[1]?.id ?? null
        }
        expect(seen).toEqual(
          ids.slice(0, 4).sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)),
        )
        expect(
          await advertisingInventoryRepository.listAccountsForHealthPage(
            { workspaceId, network: "meta", afterId: null, limit: 2 },
            tx,
          ),
        ).toEqual([])
      }))

    test("a network's listing outcome is recorded on all its discovery rows, a failure with whose gate held it", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId } = await seedOwnerWorkspace(tx, {
          prefix: "ads-outcome",
          suffix: String(Date.now()),
        })
        await tx.insert(schema.advertisingAuthorizationDiscoveryModel).values([
          {
            workspaceId,
            network: "meta",
            authorizationKind: "facebookAdsWorkspace",
            authorizationId: "a",
          },
          {
            workspaceId,
            network: "meta",
            authorizationKind: "messagingAdsConnection",
            authorizationId: "b",
          },
          {
            workspaceId,
            network: "google",
            authorizationKind: "googleAds",
            authorizationId: "c",
          },
        ])
        await advertisingDiscoveryRepository.recordNetworkOutcome(
          {
            workspaceId,
            network: "meta",
            now: T0,
            errorCategory: "throttled",
            waitReason: "budget",
          },
          tx,
        )
        const rows = await advertisingDiscoveryRepository.listForWorkspace(
          { workspaceId },
          tx,
        )
        expect(
          rows
            .map((row) => [row.network, row.lastErrorCategory, row.waitReason])
            .sort(),
        ).toEqual([
          ["google", null, null],
          ["meta", "throttled", "budget"],
          ["meta", "throttled", "budget"],
        ])
      }))

    test("the health read returns at most N accounts per network, active ones first, and says when a network has more", () =>
      withRolledBackTransaction(db, async (tx) => {
        const { workspaceId } = await seedOwnerWorkspace(tx, {
          prefix: "ads-health-cap",
          suffix: String(Date.now()),
        })
        for (const key of ["1", "2", "3"]) {
          await seedAccount(tx, {
            workspaceId,
            credentialId: "c",
            accountKey: key,
          })
        }
        const accounts =
          await advertisingInventoryRepository.listAccountsForHealth(
            { workspaceId, perNetworkLimit: 2 },
            tx,
          )
        expect(accounts).toHaveLength(2)
        expect(accounts.every((account) => account.hasMoreInNetwork)).toBe(true)
        const all = await advertisingInventoryRepository.listAccountsForHealth(
          { workspaceId, perNetworkLimit: 5 },
          tx,
        )
        expect(all).toHaveLength(3)
        expect(all.some((account) => account.hasMoreInNetwork)).toBe(false)
      }))
  },
)

describe.skipIf(!realDatabaseUrl())(
  "advertising writers against a concurrent workspace purge",
  () => {
    /** Starts a purge on its own connection (the `acquirePurgeFence` statements) and keeps it open until `release`. */
    const startPurge = async (workspaceId: string) => {
      let release: () => void = () => undefined
      const released = new Promise<void>((resolve) => {
        release = resolve
      })
      let markLocked: () => void = () => undefined
      const locked = new Promise<void>((resolve) => {
        markLocked = resolve
      })
      const purge = db.transaction(async (purger) => {
        await purger.execute(
          sql`SELECT "id" FROM "Workspace" WHERE "id" = ${workspaceId}::bigint FOR UPDATE`,
        )
        await purger
          .update(schema.workspaceModel)
          .set({ purgeStartedAt: new Date() })
          .where(eq(schema.workspaceModel.id, workspaceId))
        markLocked()
        await released
      })
      await locked
      return { release, purge }
    }

    test("an inventory pass, a sync request, a discovery write and a rediscovery that race a purge all wait for it and then write nothing", async () => {
      const { workspaceId } = await seedOwnerWorkspace(db, {
        prefix: "ads-purge-race",
        suffix: String(Date.now()),
      })
      try {
        await seedTiktokConnection(db, workspaceId)
        const accountId = await seedAccount(db, {
          workspaceId,
          credentialId: "cred-1",
          accountKey: "race",
        })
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
        const [queuedPass] = (
          await advertisingSyncRepository.queueDue(
            {
              batchSize: 500,
              now: at(1),
              queuedUntil: at(11),
              stalledBefore: at(-14),
            },
            db,
          )
        ).filter((row) => row.advertisingAccountId === accountId)
        const claimToken = "claim-race"
        const claimed = await advertisingSyncRepository.claimRun(
          {
            advertisingAccountId: accountId,
            queueToken: queuedPass?.queueToken as string,
            claimToken,
            now: at(2),
          },
          db,
        )
        const discoveryToken = "discovery-race"
        await db.insert(schema.advertisingAuthorizationDiscoveryModel).values({
          workspaceId,
          network: "google",
          authorizationKind: "googleAds",
          authorizationId: "g-race",
          status: "running",
          claimToken: discoveryToken,
        })

        const { release, purge } = await startPurge(workspaceId)
        // Each writer blocks on the purge's lock, so it starts now and settles after the purge commits.
        const writes = Promise.all([
          advertisingSyncRepository.applyInventoryPass({
            workspaceId,
            advertisingAccountId: accountId,
            claimToken,
            generation: claimed?.generation as number,
            now: at(3),
            observedAt: at(3),
            unreadFields: { campaign: [], adSet: [] },
            isComplete: true,
            campaigns: [
              {
                key: "c-after-purge",
                name: null,
                configuredStatus: null,
                effectiveStatus: null,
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
                objective: null,
              },
            ],
            adSets: [],
            ads: [],
          }),
          advertisingSyncRepository.requestPass({
            workspaceId,
            advertisingAccountId: accountId,
            requestedBy: null,
            now: at(3),
            cooldownMs: 0,
            queueExpiresAt: at(13),
          }),
          db.transaction((tx) =>
            advertisingDiscoveryRepository.lockClaimedRows(
              { workspaceId, token: discoveryToken },
              tx,
            ),
          ),
          advertisingDiscoveryRepository.requestRediscovery({
            workspaceId,
            now: at(3),
            cooldownMs: null,
          }),
          advertisingDiscoveryRepository.seedMissing({
            limit: 100,
            now: at(3),
            workspaceId,
          }),
        ])
        release()
        await purge
        const [applied, requested, discoveryOwned, rediscovery, seeded] =
          await writes
        expect(applied).toEqual({ applied: false })
        expect(requested).toEqual({ kind: "notSyncable" })
        expect(discoveryOwned).toBe(false)
        expect(rediscovery).toEqual({ kind: "noConnection" })
        expect(seeded).toBe(0)
        const campaigns = await db
          .select({ id: schema.advertisingCampaignModel.id })
          .from(schema.advertisingCampaignModel)
          .where(eq(schema.advertisingCampaignModel.workspaceId, workspaceId))
        expect(campaigns).toHaveLength(0)
        const jobs = await db
          .select({ id: schema.advertisingSyncJobModel.id })
          .from(schema.advertisingSyncJobModel)
          .where(eq(schema.advertisingSyncJobModel.workspaceId, workspaceId))
        expect(jobs).toHaveLength(0)
        const discoveryRows = await listDiscoveryRows(db, workspaceId)
        expect(discoveryRows.map((row) => row.authorizationKind)).toEqual([
          "googleAds",
        ])
      } finally {
        await db
          .delete(schema.workspaceModel)
          .where(eq(schema.workspaceModel.id, workspaceId))
      }
    })
  },
)
