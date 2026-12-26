/**
 * A read_only token must not be able to force an uncached Graph call on
 * every request — every cached Graph-backed route (`listCampaigns`,
 * `getCampaignsInsights`, `listCampaignAdAccounts`,
 * `getCampaignAdAccountDetails`, `ads.checkAdAccount`) accepts a `refresh` param, and honoring it
 * unconditionally would let a read_only caller bypass the cache at the
 * token's full rate limit on every call — the exact cost/rate surface a
 * read-only scope is meant to avoid. Only a full-permission token's
 * `refresh` is honored; a read_only caller still gets a fresh page
 * occasionally via the cache's own TTL.
 */
export const resolveForceRefresh = (
  context: { apiToken?: { permission?: string } },
  refresh: boolean | undefined,
): boolean | undefined =>
  context.apiToken?.permission === "read_only" ? false : refresh
