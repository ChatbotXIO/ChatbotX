import type { AdvertisingEntityStatus } from "@chatbotx.io/database/partials"

/**
 * Meta `effective_status` (Ad reference; docs read 2026-12-25) as the neutral
 * status. Anything unlisted is `other`: the provider text is kept next to it.
 */
const META_EFFECTIVE_STATUS: Readonly<Record<string, AdvertisingEntityStatus>> =
  {
    ACTIVE: "active",
    PAUSED: "paused",
    CAMPAIGN_PAUSED: "paused",
    ADSET_PAUSED: "paused",
    PENDING_REVIEW: "inReview",
    IN_PROCESS: "inReview",
    PREAPPROVED: "inReview",
    DISAPPROVED: "rejected",
    WITH_ISSUES: "withIssues",
    PENDING_BILLING_INFO: "withIssues",
    ARCHIVED: "archived",
    DELETED: "deleted",
  }

export const toMetaEntityStatus = (
  effectiveStatus: string | null,
  configuredStatus: string | null,
): AdvertisingEntityStatus =>
  META_EFFECTIVE_STATUS[effectiveStatus ?? configuredStatus ?? ""] ?? "other"

/**
 * Meta `account_status` (Ad account reference: 1 ACTIVE, 2 DISABLED, 3 UNSETTLED,
 * 7 PENDING_RISK_REVIEW, 8 PENDING_SETTLEMENT, 9 IN_GRACE_PERIOD, 100
 * PENDING_CLOSURE, 101 CLOSED, 201 ANY_ACTIVE, 202 ANY_CLOSED). 201 and 202 are
 * filter values, not states, and stay `other`.
 */
const META_ACCOUNT_STATUS: Readonly<Record<number, AdvertisingEntityStatus>> = {
  1: "active",
  2: "disabled",
  3: "withIssues",
  7: "inReview",
  8: "withIssues",
  9: "withIssues",
  100: "disabled",
  101: "closed",
}

export const toMetaAccountStatus = (code: number): AdvertisingEntityStatus =>
  META_ACCOUNT_STATUS[code] ?? "other"

/**
 * Google `primary_status` of a campaign, ad group and ad (v25 field pages;
 * enums CampaignPrimaryStatus, AdGroupPrimaryStatus, AdGroupAdPrimaryStatus).
 * `PENDING` is a campaign that may serve in the future (not a policy review) and
 * `ENDED` has finished: neither has a neutral status of its own, so both are
 * `other`. `LEARNING` serves. Unknown or missing never reads as active.
 * Docs only, not checked on a real account.
 */
const GOOGLE_PRIMARY_STATUS: Readonly<Record<string, AdvertisingEntityStatus>> =
  {
    ELIGIBLE: "active",
    LEARNING: "active",
    PAUSED: "paused",
    REMOVED: "deleted",
    ENDED: "other",
    PENDING: "other",
    NOT_ELIGIBLE: "withIssues",
    LIMITED: "withIssues",
    MISCONFIGURED: "withIssues",
  }

/** `PolicyReviewStatus` values that mean a review is not finished. */
const GOOGLE_OPEN_REVIEW_STATUSES: ReadonlySet<string> = new Set([
  "REVIEW_IN_PROGRESS",
  "UNDER_APPEAL",
])

/**
 * One Google entity. For an ad the policy fields come first: a `DISAPPROVED`
 * ad is `rejected`, one still in review is `inReview`, and `APPROVED_LIMITED`
 * or `AREA_OF_INTEREST_ONLY` (serves only in part of its area) is `withIssues`;
 * then its `primary_status`, which already folds in a paused ad group or
 * campaign. The entity's own `status` only matters when no `primary_status`
 * came back, and `ENABLED` alone is never "active".
 */
export function toGoogleEntityStatus(input: {
  status: string | null
  primaryStatus: string | null
  approvalStatus: string | null
  reviewStatus: string | null
}): AdvertisingEntityStatus {
  const mappedPrimaryStatus = GOOGLE_PRIMARY_STATUS[input.primaryStatus ?? ""]
  if (mappedPrimaryStatus === "deleted" || input.status === "REMOVED") {
    return "deleted"
  }
  if (input.approvalStatus === "DISAPPROVED") {
    return "rejected"
  }
  if (mappedPrimaryStatus === "paused" || input.status === "PAUSED") {
    return "paused"
  }
  if (GOOGLE_OPEN_REVIEW_STATUSES.has(input.reviewStatus ?? "")) {
    return "inReview"
  }
  if (
    input.approvalStatus === "APPROVED_LIMITED" ||
    input.approvalStatus === "AREA_OF_INTEREST_ONLY"
  ) {
    return "withIssues"
  }
  return mappedPrimaryStatus ?? "other"
}

/** Google `CustomerStatus` (v25): only `ENABLED` serves; the other three cannot serve. */
const GOOGLE_ACCOUNT_STATUS: Readonly<Record<string, AdvertisingEntityStatus>> =
  {
    ENABLED: "active",
    SUSPENDED: "disabled",
    CANCELED: "closed",
    CLOSED: "closed",
  }

export const toGoogleAccountStatus = (
  status: string | null,
): AdvertisingEntityStatus => GOOGLE_ACCOUNT_STATUS[status ?? ""] ?? "other"

/**
 * TikTok `secondary_status`, by the exact documented word (Enumeration - Ad
 * group / Ad / Campaign Secondary Status v1.3: business-api.tiktok.com/portal/docs?id=1737174886619138).
 * `operation_status` is only the on/off switch (`ENABLE` / `DISABLE` /
 * `FROZEN`): it never makes an object active. A word that is not in this table
 * (a new one, a typo, an unlisted state) is `other`, never active. A switch
 * that is `DISABLE` and has no listed word is `paused`.
 * Deleted words are decided separately (`isTiktokDeleted`). Docs only, not
 * checked on a real account.
 */
const TIKTOK_SECONDARY_STATUS: Readonly<
  Record<string, AdvertisingEntityStatus>
> = {
  // Serving.
  CAMPAIGN_STATUS_ENABLE: "active",
  ADGROUP_STATUS_DELIVERY_OK: "active",
  AD_STATUS_DELIVERY_OK: "active",
  ADGROUP_STATUS_PARTIAL_AUDIT_DELIVERY_OK: "active",
  AD_STATUS_PARTIAL_AUDIT_DELIVERY_OK: "active",
  // Switched off, itself or by a parent.
  CAMPAIGN_STATUS_DISABLE: "paused",
  ADGROUP_STATUS_DISABLE: "paused",
  ADGROUP_STATUS_CAMPAIGN_DISABLE: "paused",
  AD_STATUS_DISABLE: "paused",
  AD_STATUS_ADGROUP_DISABLE: "paused",
  AD_STATUS_CAMPAIGN_DISABLE: "paused",
  // In review.
  ADGROUP_STATUS_AUDIT: "inReview",
  AD_STATUS_AUDIT: "inReview",
  ADGROUP_STATUS_REAUDIT: "inReview",
  AD_STATUS_REAUDIT: "inReview",
  ADGROUP_STATUS_SHADOW_ADGROUP_REAUDIT: "inReview",
  ADGROUP_STATUS_ADVERTISER_AUDIT: "inReview",
  AD_STATUS_ADVERTISER_AUDIT: "inReview",
  CAMPAIGN_STATUS_ADVERTISER_AUDIT: "inReview",
  AD_STATUS_PRIVACY_POLICY_AUDIT: "inReview",
  AD_STATUS_DELIVERY_AND_REAUDIT: "inReview",
  ADGROUP_STATUS_SEARCH_KEYWORDS_IN_REVIEW: "inReview",
  // Rejected.
  ADGROUP_STATUS_AUDIT_DENY: "rejected",
  AD_STATUS_AUDIT_DENY: "rejected",
  AD_STATUS_ADGROUP_AUDIT_DENY: "rejected",
  ADGROUP_STATUS_RF_AD_AUDIT_DENY: "rejected",
  ADGROUP_STATUS_ADVERTISER_AUDIT_DENY: "rejected",
  AD_STATUS_ADVERTISER_AUDIT_DENY: "rejected",
  CAMPAIGN_STATUS_ADVERTISER_AUDIT_DENY: "rejected",
  CAMPAIGN_STATUS_REVIEW_DISAPPROVED: "rejected",
  AD_STATUS_PRIVACY_POLICY_REJECTED: "rejected",
  ADGROUP_STATUS_INDUSTRY_QUALIFICATION_DENY: "rejected",
  AD_STATUS_ADGROUP_INDUSTRY_QUALIFICATION_DENY: "rejected",
  // Cannot deliver (balance, budget, setup, partial review).
  ADGROUP_STATUS_BALANCE_EXCEED: "withIssues",
  AD_STATUS_BALANCE_EXCEED: "withIssues",
  ADGROUP_STATUS_BUDGET_EXCEED: "withIssues",
  AD_STATUS_BUDGET_EXCEED: "withIssues",
  CAMPAIGN_STATUS_BUDGET_EXCEED: "withIssues",
  ADGROUP_STATUS_CAMPAIGN_EXCEED: "withIssues",
  AD_STATUS_CAMPAIGN_EXCEED: "withIssues",
  ADGROUP_STATUS_PIXEL_UNBIND: "withIssues",
  AD_STAUS_PIXEL_UNBIND: "withIssues", // spelled so in the documentation
  ADGROUP_STATUS_INDUSTRY_QUALIFICATION_MISSING: "withIssues",
  ADGROUP_STATUS_INDUSTRY_QUALIFICATION_EXPIRED: "withIssues",
  AD_STATUS_ADGROUP_INDUSTRY_QUALIFICATION_MISSING: "withIssues",
  AD_STATUS_ADGROUP_INDUSTRY_QUALIFICATION_EXPIRED: "withIssues",
  AD_STATUS_MUSIC_AUTHORIZATION_MISSING: "withIssues",
  ADGROUP_STATUS_TRANSCODING_FAIL: "withIssues",
  AD_STATUS_TRANSCODING_FAIL: "withIssues",
  ADGROUP_STATUS_ASSET_AUTHORIZATION_LOST: "withIssues",
  AD_STATUS_ASSET_AUTHORIZATION_LOST: "withIssues",
  AD_STATUS_ADGROUP_ASSET_AUTHORIZATION_LOST: "withIssues",
  ADGROUP_STATUS_REVIEW_PARTIALLY_APPROVED: "withIssues",
  AD_STATUS_REVIEW_PARTIALLY_APPROVED: "withIssues",
  ADGROUP_STATUS_PARTIAL_AUDIT_NO_DELIVERY: "withIssues",
  AD_STATUS_PARTIAL_AUDIT_NO_DELIVERY: "withIssues",
  AD_STATUS_ADGROUP_PARTIAL_AUDIT_NO_DELIVERY: "withIssues",
  ADGROUP_STATUS_ADGROUP_QUOTA_LIMIT: "withIssues",
  AD_STATUS_AD_QUOTA_LIMIT: "withIssues",
  ADVERTISER_ACCOUNT_PUNISH: "withIssues",
  ADVERTISER_CONTRACT_PENDING: "withIssues",
}

export function toTiktokEntityStatus(input: {
  isDeleted: boolean
  operationStatus: string | null
  secondaryStatus: string | null
}): AdvertisingEntityStatus {
  if (input.isDeleted) {
    return "deleted"
  }
  const mappedStatus = TIKTOK_SECONDARY_STATUS[input.secondaryStatus ?? ""]
  if (mappedStatus) {
    return mappedStatus
  }
  return input.operationStatus === "DISABLE" ? "paused" : "other"
}

/**
 * TikTok `advertiser/info` `status` (Enumeration - Advertiser Status v1.3).
 * Docs only, not checked on a real account.
 */
const TIKTOK_ACCOUNT_STATUS: Readonly<Record<string, AdvertisingEntityStatus>> =
  {
    STATUS_ENABLE: "active",
    STATUS_DISABLE: "closed",
    STATUS_LIMIT: "disabled",
    STATUS_PENDING_CONFIRM: "inReview",
    STATUS_PENDING_VERIFIED: "inReview",
    STATUS_PENDING_CONFIRM_MODIFY: "inReview",
    STATUS_WAIT_FOR_BPM_AUDIT: "inReview",
    STATUS_WAIT_FOR_PUBLIC_AUTH: "inReview",
    STATUS_SELF_SERVICE_UNAUDITED: "inReview",
    STATUS_CONFIRM_FAIL: "rejected",
    STATUS_CONFIRM_FAIL_END: "rejected",
    STATUS_CONFIRM_MODIFY_FAIL: "rejected",
    STATUS_CONTRACT_PENDING: "withIssues",
  }

export const toTiktokAccountStatus = (
  status: string | null,
): AdvertisingEntityStatus => TIKTOK_ACCOUNT_STATUS[status ?? ""] ?? "other"

/** An exact decimal string from an integer amount in `scale` fraction digits (minor units, micros). */
export function toDecimalString(amount: number, scale: number): string {
  const isNegative = amount < 0
  const digits = String(Math.abs(Math.trunc(amount))).padStart(scale + 1, "0")
  const integerPart = digits.slice(0, digits.length - scale)
  const fractionPart = digits.slice(digits.length - scale)
  return `${isNegative ? "-" : ""}${integerPart}${fractionPart ? `.${fractionPart}` : ""}`
}
