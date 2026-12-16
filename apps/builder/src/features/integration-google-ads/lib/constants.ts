export const GOOGLE_ADS_PROVIDER = "googleAds" as const

/** Query param the OAuth round trip returns with, naming the connect session to show. */
export const SESSION_QUERY_PARAM = "session" as const

/**
 * Google Ads management page (Ads → Connections → Google Ads; no query), also
 * the target that clears `?session=`. The old Settings route redirects here.
 */
export const googleAdsSettingsPath = (workspaceId: string) =>
  `/space/${workspaceId}/ads/connections/google-ads`
