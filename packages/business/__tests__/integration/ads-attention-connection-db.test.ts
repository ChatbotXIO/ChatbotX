// @vitest-environment node
/**
 * "Needs attention" `reconnect` from a connection's own state change, against
 * a real Postgres and the production paths, with the ad sync switched off (no
 * sync, no discovery, no worker): a Meta token flagged invalid
 * (`markInvalidIfUnchanged`) or a Google connection revoked
 * (`connectionStateService.markUnhealthy`) marks its ad accounts due, so the
 * next health scan opens `reconnect`; the reconnect marks them due again and
 * the next scan resolves it. Commits for real; every test deletes its
 * workspace afterwards. Needs the env's encryption key (run through dotenv).
 */
import { and, db, eq } from "@chatbotx.io/database/client"
import type { AdvertisingAuthorizationKind } from "@chatbotx.io/database/partials"
import {
  adsAttentionItemModel,
  advertisingAccountAccessModel,
  advertisingAccountModel,
  advertisingSyncStateModel,
  connectionModel,
  integrationFacebookAdsModel,
  integrationGoogleAdsModel,
  integrationModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { encryptUtils } from "@chatbotx.io/encryption"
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

vi.mock("../../src/ads-sync/enabled-networks", () => ({
  isNetworkSyncEnabledForWorkspace: () => Promise.resolve(true),
  resolveSyncCredentials: () => Promise.resolve(new Map()),
}))

// The connect path records an audit entry, as in production.
await import("@chatbotx.io/business/audit")
const { scanAdsAttentionHealth } = await import(
  "../../src/ads-attention/scanner"
)
const { integrationFacebookAdsService } = await import(
  "../../src/integration-facebook-ads/service"
)
const { connectionStateService } = await import(
  "../../src/connection/state-service"
)

const MINUTE_MS = 60_000
const createdWorkspaces: { workspaceId: string; ownerId: string }[] = []

async function seedWorkspace(): Promise<string> {
  const suffix = crypto.randomUUID()
  const [owner] = await db
    .insert(userModel)
    .values({ email: `ads-attention-connection-${suffix}@example.test` })
    .returning({ id: userModel.id })
  const [workspace] = await db
    .insert(workspaceModel)
    .values({
      name: `ads-attention-connection-${suffix}`,
      ownerId: owner?.id ?? "",
    })
    .returning({ id: workspaceModel.id })
  const seeded = { workspaceId: workspace?.id ?? "", ownerId: owner?.id ?? "" }
  createdWorkspaces.push(seeded)
  return seeded.workspaceId
}

/** An active ad account reached through one authorization, with a sync state that has nothing due. */
async function seedAccount(input: {
  workspaceId: string
  network: "meta" | "google"
  authorizationKind: AdvertisingAuthorizationKind
  authorizationId: string
}): Promise<string> {
  const accountKey = `acct_${crypto.randomUUID()}`
  const [account] = await db
    .insert(advertisingAccountModel)
    .values({
      workspaceId: input.workspaceId,
      network: input.network,
      accountKey,
      providerStatus: input.network === "meta" ? "1" : "ENABLED",
      lastSeenAt: new Date(),
    })
    .returning({ id: advertisingAccountModel.id })
  const accountId = account?.id ?? ""
  await db.insert(advertisingAccountAccessModel).values({
    workspaceId: input.workspaceId,
    advertisingAccountId: accountId,
    authorizationKind: input.authorizationKind,
    authorizationId: input.authorizationId,
    status: "active",
  })
  await db.insert(advertisingSyncStateModel).values({
    workspaceId: input.workspaceId,
    advertisingAccountId: accountId,
    kind: "inventory",
    cadenceMinutes: 60,
    nextSyncAt: new Date(Date.now() + 30 * MINUTE_MS),
  })
  return accountKey
}

const reconnectItemStateOf = async (workspaceId: string, accountKey: string) =>
  (
    await db
      .select({ state: adsAttentionItemModel.state })
      .from(adsAttentionItemModel)
      .where(
        and(
          eq(adsAttentionItemModel.workspaceId, workspaceId),
          eq(adsAttentionItemModel.adAccountKey, accountKey),
          eq(adsAttentionItemModel.kind, "reconnect"),
        ),
      )
  )[0]?.state ?? null

const metaAuth = () => ({
  authType: "custom" as const,
  accessToken: `token-${crypto.randomUUID()}`,
  expiresAt: new Date(Date.now() + 30 * 24 * 60 * MINUTE_MS).toISOString(),
})

beforeEach(() => {
  // No sync and no discovery run in these tests: the health scanner alone reacts.
  vi.stubEnv("ADS_SYNC_ENABLED", "false")
})

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const { workspaceId, ownerId } of createdWorkspaces.splice(0)) {
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, ownerId))
  }
})

describe.skipIf(!realDatabaseUrl())(
  "reconnect from a connection's state change, with no sync running",
  () => {
    test("a Meta Ads token flagged invalid opens reconnect at the next scan; reconnecting resolves it at the next scan", async () => {
      const workspaceId = await seedWorkspace()
      const [integration] = await db
        .insert(integrationModel)
        .values({ workspaceId, integrationType: "facebookAds" })
        .returning({ id: integrationModel.id })
      const storedAuth = await encryptUtils.encryptObject(metaAuth())
      const [source] = await db
        .insert(integrationFacebookAdsModel)
        .values({
          workspaceId,
          integrationId: integration?.id ?? "",
          auth: storedAuth,
          status: "active",
        })
        .returning({
          id: integrationFacebookAdsModel.id,
          auth: integrationFacebookAdsModel.auth,
        })
      const sourceId = source?.id ?? ""
      const accountKey = await seedAccount({
        workspaceId,
        network: "meta",
        authorizationKind: "facebookAdsWorkspace",
        authorizationId: sourceId,
      })
      await scanAdsAttentionHealth()
      expect(await reconnectItemStateOf(workspaceId, accountKey)).toBeNull()

      // The Graph call got a 190: the production path flags the token.
      await integrationFacebookAdsService.markInvalidIfUnchanged({
        id: sourceId,
        workspaceId,
        authSnapshot: source?.auth,
      })
      await scanAdsAttentionHealth()
      expect(await reconnectItemStateOf(workspaceId, accountKey)).toBe("open")

      await integrationFacebookAdsService.upsert({
        workspaceId,
        auth: metaAuth(),
        tokenExpiresAt: null,
      })
      await scanAdsAttentionHealth()
      expect(await reconnectItemStateOf(workspaceId, accountKey)).toBe(
        "resolved",
      )
    })

    test("a revoked Google Ads connection opens reconnect at the next scan; connecting again resolves it at the next scan", async () => {
      const workspaceId = await seedWorkspace()
      const [integration] = await db
        .insert(integrationModel)
        .values({ workspaceId, integrationType: "googleAds" })
        .returning({ id: integrationModel.id })
      const integrationId = integration?.id ?? ""
      const [googleAds] = await db
        .insert(integrationGoogleAdsModel)
        .values({
          workspaceId,
          integrationId,
          auth: {},
          customerId: "1234567890",
        })
        .returning({ id: integrationGoogleAdsModel.id })
      const [connection] = await db
        .insert(connectionModel)
        .values({
          workspaceId,
          provider: "googleAds",
          kind: "integration",
          integrationId,
          sourceId: "1234567890",
          displayName: "Google Ads",
          status: "connected",
        })
        .returning({ id: connectionModel.id })
      const connectionId = connection?.id ?? ""
      const accountKey = await seedAccount({
        workspaceId,
        network: "google",
        authorizationKind: "googleAds",
        authorizationId: googleAds?.id ?? "",
      })
      await scanAdsAttentionHealth()
      expect(await reconnectItemStateOf(workspaceId, accountKey)).toBeNull()

      // A refresh failed for good: the production path revokes the connection.
      await connectionStateService.markUnhealthy({ connectionId })
      await scanAdsAttentionHealth()
      expect(await reconnectItemStateOf(workspaceId, accountKey)).toBe("open")

      await connectionStateService.transition({
        connectionId,
        event: "connect.completed",
      })
      await scanAdsAttentionHealth()
      expect(await reconnectItemStateOf(workspaceId, accountKey)).toBe(
        "resolved",
      )
    })
  },
)
