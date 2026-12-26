export const GRAPH_API_URL = "https://graph.facebook.com"

export const DEFAULT_API_VERSION = "v27.0"

/**
 * Decision A (out/plan/ctm-ctid-ads-manager.md "Permission/token model"): the
 * Facebook Ads OAuth principal must ALSO hold the Page permissions needed to
 * create CTM/CTID/CTWA ads (page_id/instagram_actor_id in object_story_spec,
 * promoted_object.page_id, page_welcome_message). `pages_manage_ads` /
 * `pages_read_engagement` / `pages_show_list` are confirmed required by the
 * CTM/CTID guide.
 *
 * CHANNEL-SPECIFIC scopes do NOT belong here: `whatsapp_business_management`
 * (CTWA-only, Phase-0 hypothesis for promoted_object WhatsApp-number
 * resolution) lives in the per-channel additions map
 * (`messaging-ads-scopes.ts` `MESSAGING_ADS_EXTRA_SCOPES.whatsapp`) so a
 * CTM/CTID connect never asks the user for a WhatsApp permission it does not
 * use.
 */
export const FACEBOOK_ADS_SCOPES = [
  "ads_read",
  "ads_management",
  "pages_manage_ads",
  "pages_read_engagement",
  "pages_show_list",
]

/**
 * Extra scopes asked only when a person connects to promote creator posts
 * (partnership ads), on top of the messaging-ads scopes. Never part of
 * `FACEBOOK_ADS_SCOPES`: `business_management` is required by the Content
 * Discovery API and `instagram_branded_content_ads_brand` by every partnership
 * ads call (https://developers.facebook.com/documentation/ads-commerce/marketing-api/ad-creative/partnership-ads/content-discovery-api).
 */
export const PARTNERSHIP_ADS_SCOPES = [
  "instagram_branded_content_ads_brand",
  "business_management",
] as const

/**
 * The only permissions revoked on disconnect, in revoke order. The page and
 * other scopes in `FACEBOOK_ADS_SCOPES` are shared with the Messenger,
 * Instagram, Lead Ads and WhatsApp flows of the same Facebook user, so they
 * are never revoked.
 */
export const FACEBOOK_ADS_REVOCABLE_PERMISSIONS = [
  "ads_management",
  "ads_read",
] as const
export type FacebookAdsRevocablePermission =
  (typeof FACEBOOK_ADS_REVOCABLE_PERMISSIONS)[number]

/**
 * Page size of the account edges. The "cap of 500" is NOT in Meta's documentation (docs only, not
 * checked on a real account): a page that Meta answers with less data than asked is still followed
 * by its cursor, so a lower real cap only costs more pages.
 */
export const ADS_PAGE_LIMIT = 499

/** Cursor-pagination safety cap: 20 × 499 ≈ 10k items per listing. */
export const MAX_GRAPH_PAGES = 20

/** Graph API error code for an expired/invalidated access token. */
export const GRAPH_ERROR_CODE_INVALID_TOKEN = 190

/** Row bound for reporting readers: they fetch at most this + 1 rows and flag `truncated`. */
export const REPORTING_MAX_ROWS = 10_000

/**
 * The one `action_type` each reporting metric reads from Meta's insights arrays
 * (`actions`, `action_values`, `purchase_roas`), named in `out/plan/ads-api-map.md`
 * §1. `lead` is every Meta lead (labelled as Meta's number, not our contacts).
 * The messaging conversations started metric keeps
 * `MESSAGING_CONVERSATION_STARTED_ACTION_TYPE`.
 */
export const META_REPORTING_ACTION_TYPES = {
  leads: "lead",
  newMessagingConversations: "onsite_conversion.messaging_first_reply",
  purchases: "omni_purchase",
  comments: "comment",
} as const
