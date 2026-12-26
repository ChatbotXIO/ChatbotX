import {
  type AdsAttentionKind,
  type AdvertisingNetwork,
  META_AD_EFFECTIVE_STATUSES,
} from "@chatbotx.io/database/partials"
import type { InventoryEntityRow } from "@chatbotx.io/database/repositories"

/** The level of a campaign, ad set or ad, as an attention `subjectKey` prefix. */
export type AdsAttentionObjectLevel = "campaign" | "adSet" | "ad"

/** What the rules read of one object an inventory pass stored. */
export type AdsAttentionObject = Pick<
  InventoryEntityRow,
  | "status"
  | "effectiveStatus"
  | "providerStatus"
  | "reviewStatus"
  | "statusReasons"
> & { level: AdsAttentionObjectLevel }

/** `subjectKey` of an item about one object (the account's own items use `ADS_ATTENTION_ACCOUNT_SUBJECT`). */
export const buildObjectSubjectKey = (
  level: AdsAttentionObjectLevel,
  objectKey: string,
): string => `${level}:${objectKey}`

/**
 * What one observation says about one kind on one subject. Only `healthy`
 * resolves an item; `unknown` (a value the rules do not know, a missing one)
 * leaves it as it is.
 */
export type AttentionVerdict =
  | { state: "failing"; reasonCode: string | null }
  | { state: "healthy" }
  | { state: "unknown" }

export type ObjectAttentionKind = Extract<
  AdsAttentionKind,
  "rejected" | "deliveryIssue"
>

/** The verdicts one object observation gives, for the kinds its level has. */
export type ObjectVerdicts = Partial<
  Record<ObjectAttentionKind, AttentionVerdict>
>

const HEALTHY: AttentionVerdict = { state: "healthy" }
const UNKNOWN: AttentionVerdict = { state: "unknown" }
const failing = (reasonCode: string | null): AttentionVerdict => ({
  state: "failing",
  reasonCode,
})

/**
 * The attention rules of one network, from what the PR 1 inventory already
 * stores (vendor audit `out/plan/ads-stage-2-api-audit.md`). A rule that
 * needs a field the inventory does not read is not here (see "Not checked"
 * in `docs/ads.md`).
 */
type AttentionRules = {
  /** False keeps the network's rules off: nothing is opened or resolved from its account or inventory. */
  isEnabled: boolean
  judgeAccountAvailability: (providerStatus: string | null) => AttentionVerdict
  /** Discovery's billing contribution: the account status alone. */
  judgeAccountBilling: (providerStatus: string | null) => AttentionVerdict
  judgeObject: (object: AdsAttentionObject) => ObjectVerdicts
}

/** A verdict from a lookup table: listed failing values fail, listed healthy values pass, anything else is unknown. */
const judgeByTable = (
  value: string | null,
  table: { failing: ReadonlySet<string>; healthy: ReadonlySet<string> },
  reasonCode: string | null = value,
): AttentionVerdict => {
  if (value !== null && table.failing.has(value)) {
    return failing(reasonCode)
  }
  return value !== null && table.healthy.has(value) ? HEALTHY : UNKNOWN
}

const onLevel = (
  object: AdsAttentionObject,
  level: AdsAttentionObjectLevel,
  verdict: AttentionVerdict,
): AttentionVerdict | undefined =>
  object.level === level ? verdict : undefined

/**
 * Meta `account_status` (Ad Account reference): 2 DISABLED, 7
 * PENDING_RISK_REVIEW, 100 PENDING_CLOSURE, 101 CLOSED cannot serve; 1, 3, 8,
 * 9 can. Billing: 3 UNSETTLED, 8 PENDING_SETTLEMENT, 9 IN_GRACE_PERIOD; 1 has
 * no billing state; for the others billing is unknown. 201/202 are filter
 * values and stay unknown. `disable_reason` is not read: not checked.
 */
const META_AVAILABILITY = {
  failing: new Set(["2", "7", "100", "101"]),
  healthy: new Set(["1", "3", "8", "9"]),
}
const META_BILLING = {
  failing: new Set(["3", "8", "9"]),
  healthy: new Set(["1"]),
}
/** Meta `effective_status` values (Ad reference) the rules know; any other is unknown. The ad billing values are in `AD_BILLING_STATUSES`. */
const META_KNOWN_EFFECTIVE_STATUSES: ReadonlySet<string> = new Set(
  META_AD_EFFECTIVE_STATUSES,
)

const isKnownMetaEffectiveStatus = (
  effectiveStatus: string | null,
): effectiveStatus is string =>
  effectiveStatus !== null && META_KNOWN_EFFECTIVE_STATUSES.has(effectiveStatus)

function judgeMetaObject(object: AdsAttentionObject): ObjectVerdicts {
  const effectiveStatus = object.effectiveStatus
  if (!isKnownMetaEffectiveStatus(effectiveStatus)) {
    return {
      rejected: onLevel(object, "ad", UNKNOWN),
      deliveryIssue: UNKNOWN,
    }
  }
  return {
    rejected: onLevel(
      object,
      "ad",
      effectiveStatus === "DISAPPROVED" ? failing(effectiveStatus) : HEALTHY,
    ),
    deliveryIssue:
      effectiveStatus === "WITH_ISSUES"
        ? failing(object.statusReasons[0] ?? effectiveStatus)
        : HEALTHY,
  }
}

/**
 * Google `CustomerStatus`: `SUSPENDED`, `CANCELED`, `CLOSED` cannot serve,
 * `ENABLED` can; `UNKNOWN`, `UNSPECIFIED` or missing is unknown. None says the
 * cause is payment, so Google billing is always unknown.
 */
const GOOGLE_AVAILABILITY = {
  failing: new Set(["SUSPENDED", "CANCELED", "CLOSED"]),
  healthy: new Set(["ENABLED"]),
}
/** Google ad `policy_summary.approval_status` (stored as `reviewStatus`). */
const GOOGLE_APPROVAL = {
  failing: new Set(["DISAPPROVED"]),
  healthy: new Set(["APPROVED", "APPROVED_LIMITED", "AREA_OF_INTEREST_ONLY"]),
}
/** Google campaign `primary_status`: `LIMITED` still serves (e.g. limited by budget). */
const GOOGLE_CAMPAIGN_PRIMARY_STATUS = {
  failing: new Set(["NOT_ELIGIBLE", "MISCONFIGURED"]),
  healthy: new Set([
    "ELIGIBLE",
    "LEARNING",
    "LIMITED",
    "PAUSED",
    "REMOVED",
    "ENDED",
    "PENDING",
  ]),
}

const judgeGoogleObject = (object: AdsAttentionObject): ObjectVerdicts => ({
  rejected: onLevel(
    object,
    "ad",
    judgeByTable(object.reviewStatus, GOOGLE_APPROVAL),
  ),
  deliveryIssue: onLevel(
    object,
    "campaign",
    judgeByTable(
      object.providerStatus,
      GOOGLE_CAMPAIGN_PRIMARY_STATUS,
      object.statusReasons[0] ?? object.providerStatus,
    ),
  ),
})

/**
 * TikTok rules stay OFF (plan §7: not until seen on a real payload). They are
 * written down so turning them on is a reviewed one-line change: advertiser
 * `STATUS_LIMIT` / `STATUS_DISABLE` cannot serve, a rejected ad, any object
 * whose `secondary_status` maps to `withIssues`.
 */
const TIKTOK_AVAILABILITY = {
  failing: new Set(["STATUS_LIMIT", "STATUS_DISABLE"]),
  healthy: new Set(["STATUS_ENABLE"]),
}
const TIKTOK_KNOWN_STATUSES: ReadonlySet<string> = new Set([
  "active",
  "paused",
  "inReview",
  "rejected",
  "withIssues",
  "archived",
  "deleted",
])

function judgeTiktokObject(object: AdsAttentionObject): ObjectVerdicts {
  if (!TIKTOK_KNOWN_STATUSES.has(object.status)) {
    return {
      rejected: onLevel(object, "ad", UNKNOWN),
      deliveryIssue: UNKNOWN,
    }
  }
  return {
    rejected: onLevel(
      object,
      "ad",
      object.status === "rejected" ? failing(object.providerStatus) : HEALTHY,
    ),
    deliveryIssue:
      object.status === "withIssues" ? failing(object.providerStatus) : HEALTHY,
  }
}

export const ATTENTION_RULES = {
  meta: {
    isEnabled: true,
    judgeAccountAvailability: (providerStatus) =>
      judgeByTable(providerStatus, META_AVAILABILITY),
    judgeAccountBilling: (providerStatus) =>
      judgeByTable(providerStatus, META_BILLING),
    judgeObject: judgeMetaObject,
  },
  google: {
    isEnabled: true,
    judgeAccountAvailability: (providerStatus) =>
      judgeByTable(providerStatus, GOOGLE_AVAILABILITY),
    judgeAccountBilling: () => UNKNOWN,
    judgeObject: judgeGoogleObject,
  },
  tiktok: {
    isEnabled: false,
    judgeAccountAvailability: (providerStatus) =>
      judgeByTable(providerStatus, TIKTOK_AVAILABILITY),
    judgeAccountBilling: () => UNKNOWN,
    judgeObject: judgeTiktokObject,
  },
} as const satisfies Record<AdvertisingNetwork, AttentionRules>
