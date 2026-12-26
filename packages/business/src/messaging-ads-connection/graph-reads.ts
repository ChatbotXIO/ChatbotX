import {
  type AdAccountDetails,
  type FacebookAdAccount,
  integration as facebookAdsIntegration,
  type MessagingAdInsight,
  type MetaAd,
} from "@chatbotx.io/integration-facebook-ads"
import { recordLivePaymentObservation } from "../ads-attention/payment-observation"
import {
  type FacebookAdsContext,
  withTokenInvalidation,
} from "../integration-facebook-ads/graph-reads"
import { getOrRevalidate, type SwrReadInput } from "../swr-cache"
import { buildMessagingAdsContext } from "./context"
import {
  currentMessagingAdsGeneration,
  messagingAdsCacheTag,
} from "./graph-cache"
import { type MessagingAdsIntegrationRef, messagingAdsScope } from "./scope"

/**
 * Builds the connection's context and runs a Graph read with it; a token error
 * conditionally flips the connection to `invalid` so the box transitions to
 * "reconnect needed" instead of silently serving stale data until the (long)
 * cache TTL elapses. Works on both the cold-miss path (error propagates to the
 * caller) AND the stale background refresh (getOrRevalidate swallows+logs the
 * throw, but the invalidation has already fired).
 */
async function readWithTokenInvalidation<T>(
  ref: MessagingAdsIntegrationRef,
  read: (ctx: FacebookAdsContext) => Promise<T>,
): Promise<T> {
  const ctx = await buildMessagingAdsContext(ref)
  return withTokenInvalidation(ctx, () => read(ctx))
}

// Ad-account identity/currency/status changes rarely — cache generously and
// lean on the stale-while-revalidate refresh for freshness.
const AD_ACCOUNTS_TTL_SECONDS = 24 * 60 * 60
const AD_ACCOUNTS_STALE_AFTER_SECONDS = 60
/** v3: entries cached before `userTasks` existed (v2, kept up to a day) are never read. Bump it when the cached shape changes. */
const AD_ACCOUNT_DETAILS_CACHE_PREFIX = "msgads:ad-account-details:v3"
const AD_ACCOUNT_DETAILS_TTL_SECONDS = 24 * 60 * 60
const AD_ACCOUNT_DETAILS_STALE_AFTER_SECONDS = 5 * 60
// effective_status can change quickly (Meta review, delivery pausing) — kept
// short-lived.
const ADS_STATUS_TTL_SECONDS = 10 * 60
const ADS_STATUS_STALE_AFTER_SECONDS = 20
// Ads Insights (performance) — a live Meta metrics read, so short-lived like
// effective_status; ~10min TTL keeps the box from hammering Graph on every
// render, ~60s stale-after means a manual "Refresh" still feels responsive.
const ADS_INSIGHTS_TTL_SECONDS = 10 * 60
const ADS_INSIGHTS_STALE_AFTER_SECONDS = 60
const DEFAULT_INSIGHTS_DATE_PRESET = "maximum"

type MessagingAdsReadInput = MessagingAdsIntegrationRef & {
  forceRefresh?: boolean
}

/** One cached Graph resource of a connection scope: tagged and generation-guarded so `invalidateMessagingAdsCache(scope)` clears it and discards racing refreshes. */
async function readCached<T>(
  scope: string,
  input: Pick<
    SwrReadInput<T>,
    "key" | "ttlSeconds" | "staleAfterSeconds" | "forceRefresh" | "fetch"
  >,
): Promise<T> {
  return await getOrRevalidate({
    ...input,
    tags: [messagingAdsCacheTag(scope)],
    readGeneration: () => currentMessagingAdsGeneration(scope),
  })
}

/** Cached ad-account list for one integration's connection — through the SWR cache described in out/plan/ctwa-ctm-ctid-box-merge.md Phase 2/v3 correction #7. */
export function listCachedMessagingAdAccounts(
  input: MessagingAdsReadInput,
): Promise<FacebookAdAccount[]> {
  const scope = messagingAdsScope(input)
  return readCached(scope, {
    key: `msgads:ad-accounts:${scope}`,
    ttlSeconds: AD_ACCOUNTS_TTL_SECONDS,
    staleAfterSeconds: AD_ACCOUNTS_STALE_AFTER_SECONDS,
    forceRefresh: input.forceRefresh,
    fetch: () =>
      readWithTokenInvalidation(input, async (ctx) =>
        facebookAdsIntegration.runAction("getAdAccounts", { ctx }),
      ),
  })
}

export function getCachedMessagingAdAccountDetails(
  input: MessagingAdsReadInput & { adAccountId: string },
): Promise<AdAccountDetails> {
  const scope = messagingAdsScope(input)
  return readCached(scope, {
    key: `${AD_ACCOUNT_DETAILS_CACHE_PREFIX}:${scope}:${input.adAccountId}`,
    ttlSeconds: AD_ACCOUNT_DETAILS_TTL_SECONDS,
    staleAfterSeconds: AD_ACCOUNT_DETAILS_STALE_AFTER_SECONDS,
    forceRefresh: input.forceRefresh,
    fetch: async () => {
      const details = await readWithTokenInvalidation(input, async (ctx) =>
        facebookAdsIntegration.runAction("getAdAccountDetails", {
          ctx,
          props: { adAccountId: input.adAccountId },
        }),
      )
      // Only a live read is an observation (a cached one was recorded when it was read).
      await recordLivePaymentObservation({
        workspaceId: input.workspaceId,
        adAccountId: input.adAccountId,
        details,
        now: new Date(),
      })
      return details
    },
  })
}

/** Cached `effective_status` batch read for the list view — keyed by a STABLE SORTED ad-id list per ad account (the Graph read is account-scoped) so the same set of ads always resolves to the same cache key regardless of DB row order. */
export function listCachedMessagingAdsEffectiveStatus(
  input: MessagingAdsReadInput & { adAccountId: string; adIds: string[] },
): Promise<MetaAd[]> {
  const scope = messagingAdsScope(input)
  const sortedAdIds = [...input.adIds].sort()
  return readCached(scope, {
    key: `msgads:ads-status:${scope}:${input.adAccountId}:${sortedAdIds.join(",")}`,
    ttlSeconds: ADS_STATUS_TTL_SECONDS,
    staleAfterSeconds: ADS_STATUS_STALE_AFTER_SECONDS,
    forceRefresh: input.forceRefresh,
    fetch: () =>
      readWithTokenInvalidation(input, async (ctx) =>
        facebookAdsIntegration.runAction("listMessagingAdsByIds", {
          ctx,
          props: { adAccountId: input.adAccountId, adIds: input.adIds },
        }),
      ),
  })
}

/**
 * Cached Ads Insights (impressions/reach/spend/clicks/messaging conversations
 * started/cost-per-conversation) for the box's separate "Ads Insights"
 * panel — deliberately NOT part of `listCachedMessagingAdsEffectiveStatus` or
 * `messagingAdCampaignService.list()` (out/plan "insights load via a
 * SEPARATE API call so the ads LIST stays fast"). Keyed by a STABLE SORTED
 * ad-id list + `datePreset` (mirrors the effective-status cache) so the same
 * request always resolves to the same cache key regardless of caller-side
 * ordering.
 *
 * `adAccountId` is required here even though the box's identity is
 * `(channel, integrationId)`: Meta's `/insights` endpoint is inherently
 * scoped to ONE ad account (`GET /act_{adAccountId}/insights`), and a
 * `MessagingAdOperation` records its ad account per-row (the wizard lets a
 * workspace pick a different ad account per ad), so there is no single
 * "the box's ad account" to infer server-side. Callers with ads spread
 * across more than one ad account call this once per distinct ad account —
 * still never once per AD, so the "no N+1" guarantee holds per ad account.
 */
export function listCachedMessagingAdsInsights(
  input: MessagingAdsReadInput & {
    adAccountId: string
    adIds: string[]
    datePreset?: string
  },
): Promise<MessagingAdInsight[]> {
  if (input.adIds.length === 0) {
    return Promise.resolve([])
  }
  const scope = messagingAdsScope(input)
  const sortedAdIds = [...input.adIds].sort()
  const datePreset = input.datePreset ?? DEFAULT_INSIGHTS_DATE_PRESET
  return readCached(scope, {
    key: `msgads:ads-insights:${scope}:${input.adAccountId}:${datePreset}:${sortedAdIds.join(",")}`,
    ttlSeconds: ADS_INSIGHTS_TTL_SECONDS,
    staleAfterSeconds: ADS_INSIGHTS_STALE_AFTER_SECONDS,
    forceRefresh: input.forceRefresh,
    fetch: () =>
      readWithTokenInvalidation(input, async (ctx) =>
        facebookAdsIntegration.runAction("getMessagingAdsInsights", {
          ctx,
          props: {
            adAccountId: input.adAccountId,
            adIds: input.adIds,
            datePreset,
          },
        }),
      ),
  })
}
