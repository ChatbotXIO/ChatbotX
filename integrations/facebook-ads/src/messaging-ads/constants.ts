/**
 * SINGLE central manifest for every Meta Marketing API enum/literal value the
 * in-app messaging-ads manager (CTM/CTID/CTWA) sends or reads, pinned against
 * `DEFAULT_API_VERSION` (see `../constants.ts`). Sourced from:
 *   - out/plan/ctm-ctid-ads-manager.md (base CTM/CTID flow)
 *   - out/plan/ctwa-ads-manager.md (WhatsApp delta)
 * Every create-side value here has been verified against the v23.0 docs (re-check on v27.0) AND a
 * live ad create (campaign → ad set → creative → ad). The few values that a
 * live create does NOT exercise — read-side insights `action_type` (attribution
 * window per destination) and the `page_welcome_message` JSON contract — are
 * still flagged `// Phase 0 confirm`. Correcting an enum means editing ONLY
 * this file — no other module should inline a Meta literal.
 */

export type MessagingAdChannel = "messenger" | "instagram" | "whatsapp"

export const MESSAGING_AD_CHANNELS: readonly MessagingAdChannel[] = [
  "messenger",
  "instagram",
  "whatsapp",
]

// ---------------------------------------------------------------------------
// Campaign
// ---------------------------------------------------------------------------

/** Fixed objective for the MVP messaging path — do NOT reuse for OUTCOME_TRAFFIC/OUTCOME_SALES flows. */
export const MESSAGING_CAMPAIGN_OBJECTIVE = "OUTCOME_ENGAGEMENT" as const

export const CAMPAIGN_BUYING_TYPE_AUCTION = "AUCTION" as const

export const META_STATUS = {
  paused: "PAUSED",
  active: "ACTIVE",
  deleted: "DELETED",
  archived: "ARCHIVED",
} as const

/**
 * Meta's `special_ad_categories` enum. Selecting a value other than "NONE"
 * triggers server-side targeting restriction (see
 * `messaging-ads/special-ad-category.ts`) — never treat this as UI-only.
 */
export const specialAdCategories = [
  "NONE",
  "HOUSING",
  "EMPLOYMENT",
  "CREDIT",
  "FINANCIAL_PRODUCTS_SERVICES",
  "ISSUES_ELECTIONS_POLITICS",
  "ONLINE_GAMBLING_AND_GAMING",
] as const
export type SpecialAdCategory = (typeof specialAdCategories)[number]

/**
 * ONLY Housing/Employment/Credit strip age/gender/detailed targeting. This is
 * intentional and NOT missing `ISSUES_ELECTIONS_POLITICS`: social-issues/
 * elections/politics ads carry different rules (e.g. an 18+ minimum, disclaimer
 * requirements) — not the HEC audience-field strip — so they must NOT be added
 * here. // Phase 0 confirm any per-region 18+ floor the API enforces.
 */
export const RESTRICTED_SPECIAL_AD_CATEGORIES: readonly SpecialAdCategory[] = [
  "HOUSING",
  "EMPLOYMENT",
  "CREDIT",
  "FINANCIAL_PRODUCTS_SERVICES",
]

/**
 * Categories for which Meta HARD-REQUIRES `special_ad_category_country`.
 * Per Meta's Special Ad Categories docs this is ONLY
 * `ISSUES_ELECTIONS_POLITICS` ("you must also set a special_ad_category_country").
 * For HOUSING/EMPLOYMENT/CREDIT/FINANCIAL_PRODUCTS_SERVICES the country is
 * OPTIONAL — the docs say it "will default to your listed tax country, if it is
 * not set" — so never force it there.
 */
export const COUNTRY_REQUIRED_SPECIAL_AD_CATEGORIES: readonly SpecialAdCategory[] =
  ["ISSUES_ELECTIONS_POLITICS"]

/** True when the chosen categories include one that hard-requires a country. */
export function requiresSpecialAdCategoryCountry(
  categories: readonly string[],
): boolean {
  const required = COUNTRY_REQUIRED_SPECIAL_AD_CATEGORIES as readonly string[]
  return categories.some((category) => required.includes(category))
}

// ---------------------------------------------------------------------------
// Ad set
// ---------------------------------------------------------------------------

/**
 * Verified against Meta Marketing API v23.0 docs AND a live ad-set create:
 * under `OUTCOME_ENGAGEMENT` the docs list `CONVERSATIONS` as a valid
 * `optimization_goal` ("Engagement objective can optimize for CONVERSATIONS"),
 * paired with `billing_event: "IMPRESSIONS"` and `LOWEST_COST_WITHOUT_CAP`
 * bidding — which requires NO `bid_amount` (docs: `bid_amount` is required only
 * for `*_BID_CAP`/`COST_CAP` strategies). This is the ONE place to change the
 * default if the desired optimization ever changes.
 *
 * NOTE (v23.0 enforcement, observed live): ad set CREATE additionally requires
 * an explicit `targeting.targeting_automation.advantage_audience` (0|1) or
 * Meta rejects with code 100 "Advantage Audience Flag Required" — even for
 * countries-only targeting. The flag is set in `mapTargeting`
 * (`@chatbotx.io/business` messaging-ads mappers), typed required on
 * `MessagingAdTargeting`.
 */
export const MESSAGING_AD_SET_OPTIMIZATION_GOAL = "CONVERSATIONS" as const
export const MESSAGING_AD_SET_BILLING_EVENT = "IMPRESSIONS" as const
export const MESSAGING_AD_SET_BID_STRATEGY = "LOWEST_COST_WITHOUT_CAP" as const

/**
 * `destination_type` per channel. Verified against v23.0 docs + a live ad-set
 * create: single-destination in-app click-to-message ads use `MESSENGER` /
 * `INSTAGRAM_DIRECT` / `WHATSAPP`. The newer `MESSAGING_*` enum family
 * (`MESSAGING_MESSENGER`/`MESSAGING_INSTAGRAM_DIRECT`/`MESSAGING_WHATSAPP`) is
 * for the SEPARATE website-to-messaging and click-to-multidestination flows,
 * which this manager does not use.
 */
export const MESSAGING_AD_DESTINATION_TYPE_BY_CHANNEL: Record<
  MessagingAdChannel,
  string
> = {
  messenger: "MESSENGER",
  instagram: "INSTAGRAM_DIRECT",
  whatsapp: "WHATSAPP",
}

/**
 * `call_to_action.type` per channel — verified against v23.0 docs: the three
 * messaging CTAs are exactly `MESSAGE_PAGE` (Messenger), `INSTAGRAM_MESSAGE`
 * (Instagram) and `WHATSAPP_MESSAGE` (WhatsApp). `value.app_destination` uses
 * the same per-channel value as `destination_type` (docs show the CTA carrying
 * `{app_destination: MESSENGER}` etc.).
 */
export const MESSAGING_AD_CTA_TYPE_BY_CHANNEL: Record<
  MessagingAdChannel,
  string
> = {
  messenger: "MESSAGE_PAGE",
  instagram: "INSTAGRAM_MESSAGE",
  whatsapp: "WHATSAPP_MESSAGE",
}

// ---------------------------------------------------------------------------
// Ads Insights (performance) — Ads Insights read for the box's separate
// "performance" panel (impressions/reach/spend/clicks/messaging conversations
// started/cost-per-conversation), never joined into `listMessagingAdsByIds`.
// ---------------------------------------------------------------------------

/**
 * `action_type` Meta's `/insights` `actions[]`/`cost_per_action_type[]`
 * arrays use for "messaging conversation started" on every channel.
 * To confirm: the CTM/CTID/CTWA guides' worked examples all show this
 * 7-day click-attribution value, but it is NOT yet verified against a live
 * response for Messenger, Instagram Direct and WhatsApp (release gate).
 */
export const MESSAGING_CONVERSATION_STARTED_ACTION_TYPE =
  "onsite_conversion.messaging_conversation_started_7d"

/** Kind of `promoted_object` payload a channel's ad set needs. */
export type PromotedObjectKind = "pageOnly" | "pageAndWhatsappNumber"

export type MessagingAdChannelConfig = {
  destinationType: string
  ctaType: string
  /** `call_to_action.value.app_destination` — derived, never user-chosen. */
  ctaAppDestination: string
  /** CTID requires `object_story_spec.instagram_actor_id`. */
  needsInstagramActor: boolean
  promotedObjectKind: PromotedObjectKind
}

/**
 * Channel-agnostic config map — mirrors the `channelUserDataBuilders` /
 * `ADS_INTEGRATION_FK_BY_CHANNEL` resolver-map pattern used elsewhere in the
 * ads pipeline (`packages/business/src/ads-conversion/channel-fields.ts`,
 * `integrations/meta-conversions/src/apis/events.ts`). Every per-channel
 * derived value used by the create/publish flow lives HERE — no channel
 * `if`/`switch` belongs in the API or business layers.
 */
export const messagingAdConfigByChannel: Record<
  MessagingAdChannel,
  MessagingAdChannelConfig
> = {
  messenger: {
    destinationType: MESSAGING_AD_DESTINATION_TYPE_BY_CHANNEL.messenger,
    ctaType: MESSAGING_AD_CTA_TYPE_BY_CHANNEL.messenger,
    ctaAppDestination: MESSAGING_AD_DESTINATION_TYPE_BY_CHANNEL.messenger,
    needsInstagramActor: false,
    promotedObjectKind: "pageOnly",
  },
  instagram: {
    destinationType: MESSAGING_AD_DESTINATION_TYPE_BY_CHANNEL.instagram,
    ctaType: MESSAGING_AD_CTA_TYPE_BY_CHANNEL.instagram,
    ctaAppDestination: MESSAGING_AD_DESTINATION_TYPE_BY_CHANNEL.instagram,
    needsInstagramActor: true,
    promotedObjectKind: "pageOnly",
  },
  whatsapp: {
    destinationType: MESSAGING_AD_DESTINATION_TYPE_BY_CHANNEL.whatsapp,
    ctaType: MESSAGING_AD_CTA_TYPE_BY_CHANNEL.whatsapp,
    ctaAppDestination: MESSAGING_AD_DESTINATION_TYPE_BY_CHANNEL.whatsapp,
    needsInstagramActor: false,
    promotedObjectKind: "pageAndWhatsappNumber",
  },
}

// ---------------------------------------------------------------------------
// Ad creative image storage — NOT a Meta API literal, but colocated here (a
// plain-literal, `ky`/server-import-free file) as the SINGLE shared manifest
// the browser upload button, the create-time preflight, and the oRPC schema
// all import, so the byte cap / MIME allowlist / storage prefix can never
// drift between client and server.
// ---------------------------------------------------------------------------

/** ~10MB — mirrors the former ~10MB base64-char cap, now a real byte limit checked via `headObject` BEFORE any bytes are buffered. */
export const MAX_MESSAGING_AD_IMAGE_BYTES = 10 * 1024 * 1024

export const MESSAGING_AD_IMAGE_MIME_ALLOWLIST = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
] as const
export type MessagingAdImageMimeType =
  (typeof MESSAGING_AD_IMAGE_MIME_ALLOWLIST)[number]

/**
 * `File.subType` (and the presigned-upload request `type`) tag for a
 * messaging-ad creative image upload — the create-time preflight's ownership
 * proof rejects any `File` row not carrying this tag. Duplicated as a plain
 * literal (not imported) in `packages/database/src/partials/file.ts`'s
 * `uploadTypes` enum and `apps/builder/.../features/import/schemas/presign.ts`'s
 * `subType` union, the same way `messagingAdChannelTypes` duplicates
 * `adsEligibleChannelTypes` — `database`/`apps/builder` cannot depend on this
 * integration package for a single string literal.
 */
export const MESSAGING_AD_CREATIVE_UPLOAD_KIND = "adsCampaignCreative" as const

/**
 * Presigned-upload storage prefix for one workspace's ad-creative images —
 * shared by the browser uploader (`uploadPath`), the upload-path authz
 * handler, and the create-time preflight's ownership check so they can never
 * drift apart. No trailing slash (callers append one when checking a strict
 * prefix match).
 */
export function buildMessagingAdCreativeStoragePrefix(
  workspaceId: string,
): string {
  return `public/space/${workspaceId}/ads-campaign/creatives`
}

export type PromotedObject = {
  page_id: string
  /**
   * Verified against v23.0 docs: the WhatsApp click-to-message `promoted_object`
   * carries `whatsapp_phone_number` — a numeric string, the WhatsApp phone
   * number for the promoted ad. It is NOT `page_number_id` (the phone number's
   * Graph id) — different field, different value form.
   */
  whatsapp_phone_number?: string
}

/**
 * Per-channel `promoted_object` builder — the other half of the config-map
 * pattern above. `whatsappPhoneNumber` must already be normalized E.164
 * without the leading `+` (mirrors `normalizeWhatsappDisplayPhoneNumber` in
 * `integrations/whatsapp`).
 */
export function buildPromotedObject(
  channel: MessagingAdChannel,
  input: { pageId: string; whatsappPhoneNumber?: string | null },
): PromotedObject {
  const config = messagingAdConfigByChannel[channel]
  if (config.promotedObjectKind === "pageOnly") {
    return { page_id: input.pageId }
  }
  if (!input.whatsappPhoneNumber) {
    throw new Error(
      "buildPromotedObject: whatsapp channel requires whatsappPhoneNumber",
    )
  }
  return {
    page_id: input.pageId,
    whatsapp_phone_number: input.whatsappPhoneNumber,
  }
}

/**
 * With any `filtering` present Meta silently drops ads that are not ACTIVE
 * (verified live: a paused/archived ad returns `data: []`), so every filtered
 * read, id-list reads included, must widen the status filter or a stopped
 * campaign would lose its history.
 */
export const ALL_ADS_EFFECTIVE_STATUSES = [
  "ACTIVE",
  "PAUSED",
  "DELETED",
  "PENDING_REVIEW",
  "DISAPPROVED",
  "PREAPPROVED",
  "PENDING_BILLING_INFO",
  "CAMPAIGN_PAUSED",
  "ARCHIVED",
  "ADSET_PAUSED",
  "IN_PROCESS",
  "WITH_ISSUES",
]

/**
 * The status filter of an `id IN` read on the ads edge (`listAdsByIds`): every
 * status but `DELETED`. Meta refuses a filtered read that names `DELETED`
 * (verified live, 2027-01-02): HTTP 400, code 100, subcode 1815001, "Requesting
 * for deleted objects is not supported in this endpoint". A deleted ad is then
 * simply not returned.
 */
export const ID_LOOKUP_EFFECTIVE_STATUSES = ALL_ADS_EFFECTIVE_STATUSES.filter(
  (status) => status !== "DELETED",
)

// ---------------------------------------------------------------------------
// Creator partnership ads (Content Discovery API + boost-existing-post creative)
// https://developers.facebook.com/documentation/ads-commerce/marketing-api/ad-creative/partnership-ads
// ---------------------------------------------------------------------------

export const PARTNERSHIP_PLATFORM_INSTAGRAM = "INSTAGRAM" as const

/** Paired with `billing_event=IMPRESSIONS` on Meta's billing-events page. */
export const PARTNERSHIP_AD_SET_OPTIMIZATION_GOAL = "POST_ENGAGEMENT" as const

/**
 * The engagement happens on the boosted post ("On your ad" in Ads Manager).
 * Without it Meta took the ad set as a website one and refused the ad with
 * #100/2446383 "requires an external website URL" (live, 2026-12-25).
 * `ON_POST` is the ENGAGEMENT value in Meta's outcome-objective changelog:
 * https://developers.facebook.com/docs/graph-api/changelog/non-versioned-changes/jan-31-2022/
 */
export const PARTNERSHIP_AD_SET_DESTINATION_TYPE = "ON_POST" as const

/** `branded_content.ad_format` 1: renders both identities (the documented default). */
export const PARTNERSHIP_AD_FORMAT_BOTH_IDENTITIES = 1 as const

/** Content Discovery fields; every one is listed in the field table of the API page. */
export const PARTNERSHIP_CONTENT_FIELDS =
  "content_id,permalink,caption,media_type,creation_time,author{display_name,ig_user_id},ad_usage,partnership_info{tagged_partner{ig_user_id,fb_page_id},ad_eligibility,permission_status,eligibility_errors{code,message,severity}}"

/** Ad eligibility value meaning Meta accepts the post in an ad (compared without case: the API sends `ad_ready`). */
export const PARTNERSHIP_AD_READY = "AD_READY" as const
