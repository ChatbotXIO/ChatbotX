import {
  classifyAdsProviderError,
  type FacebookAdInsight,
  type FacebookAdsAuthValue,
  integration as facebookAdsIntegration,
} from "@chatbotx.io/integration-facebook-ads"
import { withCache } from "@chatbotx.io/redis"
import { buildContext, type IntegrationContext } from "../integration-context"
import {
  type AdsConnectionHandle,
  adsConnectionHandle,
  decryptFacebookAdsAuth,
} from "./connection-handle"
import { facebookAdsCacheTags, integrationFacebookAdsService } from "./service"

export { integration as facebookAdsIntegration } from "@chatbotx.io/integration-facebook-ads"

const FB_LIST_CACHE_TTL_SECONDS = 60
const FB_INSIGHTS_CACHE_TTL_SECONDS = 60 * 60

export const buildFacebookAdsContext = async (
  workspaceId: string,
): Promise<FacebookAdsContext> => {
  const row =
    await integrationFacebookAdsService.findByWorkspaceIdOrFail(workspaceId)
  const connection = adsConnectionHandle(() =>
    integrationFacebookAdsService.markInvalidIfUnchanged({
      id: row.id,
      workspaceId,
      authSnapshot: row.auth,
    }),
  )
  let auth: FacebookAdsAuthValue
  try {
    auth = await decryptFacebookAdsAuth(row.auth)
  } catch (error) {
    // An undecodable blob never recovers on its own — flag it so the UI asks
    // for a reconnect instead of failing the same way on every call.
    await connection.markInvalidIfUnchanged()
    throw error
  }
  const ctx = await buildContext({
    workspaceId,
    integrationType: "facebookAds",
    integration: { ...row, auth },
  })
  return { ...ctx, connection }
}

/**
 * Runs a Graph call made with `ctx` and, only for a token error (Graph 190/102),
 * flips the connection the context was built from to `invalid` — conditionally,
 * so a late error from an old token never invalidates a reconnect. Permission,
 * throttle and config errors never invalidate. Always rethrows.
 */
export async function withTokenInvalidation<T>(
  ctx: { connection: AdsConnectionHandle },
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (classifyAdsProviderError(error).category === "tokenInvalid") {
      await ctx.connection.markInvalidIfUnchanged()
    }
    throw error
  }
}

// Deliberately the shared `IntegrationContext<FacebookAdsAuthValue>` shape,
// not `Awaited<ReturnType<typeof buildFacebookAdsContext>>` — `getContext`
// resolvers passed into `getCachedAdInsights` (below) also come from `buildMessagingAdsContext`
// (`@chatbotx.io/business/messaging-ads-connection`, the box's per-integration
// connection), which produces byte-identical shape via the same
// `buildContextWithAuthStore` under the hood. See
// `packages/business/src/ads-analytics/service.ts`'s
// `buildContextResolverBySource`.
export type FacebookAdsContext = IntegrationContext<FacebookAdsAuthValue> & {
  connection: AdsConnectionHandle
}

export function getCachedAdAccounts(workspaceId: string) {
  return withCache(
    `fb-ads:ad-accounts:${workspaceId}`,
    async () => {
      const ctx = await buildFacebookAdsContext(workspaceId)
      return withTokenInvalidation(ctx, () =>
        facebookAdsIntegration.runAction("getAdAccounts", { ctx }),
      )
    },
    {
      ttl: FB_LIST_CACHE_TTL_SECONDS,
      tags: [facebookAdsCacheTags(workspaceId).lists],
    },
  )
}

export function getCachedCustomAudiences(input: {
  workspaceId: string
  adAccountId: string
}) {
  return withCache(
    `fb-ads:custom-audiences:${input.workspaceId}:${input.adAccountId}`,
    async () => {
      const ctx = await buildFacebookAdsContext(input.workspaceId)
      return withTokenInvalidation(ctx, () =>
        facebookAdsIntegration.runAction("getCustomAudiences", {
          ctx,
          props: { adAccountId: input.adAccountId },
        }),
      )
    },
    {
      ttl: FB_LIST_CACHE_TTL_SECONDS,
      tags: [facebookAdsCacheTags(input.workspaceId).lists],
    },
  )
}

/**
 * HIGH-4: `getContext` is resolved by the caller (once per request, shared
 * across every account in the fan-out — see `memoizeOnce` in
 * `ads-analytics/service.ts`) instead of being resolved here inside the
 * cache callback. Resolving it here would re-fetch + re-decrypt the same
 * workspace credential once per account on every cache-miss fan-out. The
 * resolved context (holding a decrypted access token) is only ever passed
 * in-memory — never itself stored in `withCache`/Redis.
 */
export function getCachedAdInsights(input: {
  workspaceId: string
  adAccountId: string
  since: string
  until: string
  /** `1`: one row per day (own cache namespace); omitted: one row per ad for the whole range. */
  timeIncrement?: 1
  getContext: () => Promise<FacebookAdsContext>
}): Promise<FacebookAdInsight[]> {
  const keyPrefix = input.timeIncrement
    ? "fb-ads:insights-daily:v2"
    : "fb-ads:insights:v3"
  return withCache(
    `${keyPrefix}:${input.workspaceId}:${input.adAccountId}:${input.since}:${input.until}`,
    async () => {
      const ctx = await input.getContext()
      return withTokenInvalidation(ctx, () =>
        facebookAdsIntegration.runAction("getAdInsights", {
          ctx,
          props: {
            adAccountId: input.adAccountId,
            since: input.since,
            until: input.until,
            timeIncrement: input.timeIncrement,
          },
        }),
      )
    },
    {
      ttl: FB_INSIGHTS_CACHE_TTL_SECONDS,
      tags: [facebookAdsCacheTags(input.workspaceId).insights],
    },
  )
}
