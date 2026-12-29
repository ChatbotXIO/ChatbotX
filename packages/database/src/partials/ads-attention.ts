import z from "zod"
import type { AdvertisingNetwork } from "./advertising-inventory"

/**
 * What needs the seller's attention on an ad account or one of its objects
 * (plan `out/plan/ads-stage-2-sync-alerts-plan.md` §5 PR 2). Payment is split
 * on purpose: `billingWarning` (the account still serves), `paymentBlocker`
 * (a payment method confirmed absent; unknown is never one) and
 * `accountUnavailable` (it cannot serve; the cause is not claimed).
 */
export const adsAttentionKinds = z.enum([
  "accountUnavailable",
  "billingWarning",
  "paymentBlocker",
  "rejected",
  "deliveryIssue",
  "reconnect",
  "syncFailing",
])
export type AdsAttentionKind = z.infer<typeof adsAttentionKinds>

export const adsAttentionStates = z.enum(["open", "resolved"])
export type AdsAttentionState = z.infer<typeof adsAttentionStates>

/** A state change of an attention item, as recorded in the outbox (one row per episode and transition). */
export const adsAttentionTransitions = z.enum(["opened", "resolved"])
export type AdsAttentionTransition = z.infer<typeof adsAttentionTransitions>

/**
 * Which writer observed a transition, kept on its outbox row for support:
 * discovery (the account list), an inventory pass, the health scanner, a live
 * account read (the ad wizard / `ads.checkAdAccount`) or the account's
 * deletion (its items resolve with it).
 */
export const adsAttentionSources = z.enum([
  "discovery",
  "inventory",
  "healthScanner",
  "liveCheck",
  "deletion",
])
export type AdsAttentionSource = z.infer<typeof adsAttentionSources>

/**
 * What one observation says about one kind on one subject. Only `healthy`
 * resolves an item; `unknown` (a value the rules do not know, a missing one,
 * an object the pass could not store) leaves it as it is. Stored for the two
 * billing contributions of an account and on the writer-produced changes
 * (which are never `unknown`: an unknown verdict changes nothing).
 */
export const adsAttentionVerdicts = z.enum(["failing", "healthy", "unknown"])
export type AdsAttentionVerdict = z.infer<typeof adsAttentionVerdicts>

/**
 * How the webhook dispatcher finished an outbox row: `recorded` (deliveries
 * or summary members were written for its recipients) or `noSubscribers` (no
 * webhook selected it when it was written, or every one of them was deleted,
 * turned off or disabled before the hand-off).
 */
export const adsAttentionDispatchOutcomes = z.enum([
  "recorded",
  "noSubscribers",
])
export type AdsAttentionDispatchOutcome = z.infer<
  typeof adsAttentionDispatchOutcomes
>

/**
 * Why a transition went into a webhook's storm summary instead of alone:
 * `parent` (an open account-level `accountUnavailable`/`reconnect` item hid a
 * child opening), `limit` (over the individual openings allowed per window)
 * or `opening` (a resolution whose opening was summarized).
 */
export const adsAttentionSummaryReasons = z.enum(["parent", "limit", "opening"])
export type AdsAttentionSummaryReason = z.infer<
  typeof adsAttentionSummaryReasons
>

/** Account-level kinds that hide child openings of {@link ADS_ATTENTION_PARENT_SUPPRESSED_KINDS} from webhooks (they go into the summary). */
export const ADS_ATTENTION_PARENT_KINDS = [
  "accountUnavailable",
  "reconnect",
] as const satisfies readonly AdsAttentionKind[]

/** Child kinds an open parent item hides from webhooks. */
export const ADS_ATTENTION_PARENT_SUPPRESSED_KINDS = [
  "rejected",
  "deliveryIssue",
] as const satisfies readonly AdsAttentionKind[]

/** `subjectKey` of an item about the ad account itself; an object uses `<level>:<key>`. */
export const ADS_ATTENTION_ACCOUNT_SUBJECT = "account"

/** Meta ad `effective_status` values (Ad reference) the attention rules know; any other is unknown. */
export const META_AD_EFFECTIVE_STATUSES = [
  "ACTIVE",
  "PAUSED",
  "CAMPAIGN_PAUSED",
  "ADSET_PAUSED",
  "PENDING_REVIEW",
  "IN_PROCESS",
  "PREAPPROVED",
  "DISAPPROVED",
  "WITH_ISSUES",
  "PENDING_BILLING_INFO",
  "ARCHIVED",
  "DELETED",
] as const

/**
 * Per network with an ad-level billing signal: the ad `effective_status`
 * values that mean the ad waits for billing (`hold`) among the values the
 * rules know (`known`; any other is unknown). A network without a signal has
 * no entry. One source for the attention rules and for the partial indexes
 * and queries of the inventory's billing coverage
 * (`buildAdBillingHoldCondition`), so the query always matches its index.
 */
export type AdBillingStatuses = {
  hold: readonly string[]
  known: readonly string[]
}

/** Meta: `PENDING_BILLING_INFO` (the ad waits for a payment method). */
export const META_AD_BILLING_STATUSES: AdBillingStatuses = {
  hold: ["PENDING_BILLING_INFO"],
  known: META_AD_EFFECTIVE_STATUSES,
}

export const AD_BILLING_STATUSES: Partial<
  Record<AdvertisingNetwork, AdBillingStatuses>
> = {
  meta: META_AD_BILLING_STATUSES,
}

const toSqlLiteralList = (values: readonly string[]): string =>
  values.map((value) => `'${value.replaceAll("'", "''")}'`).join(", ")

/**
 * SQL text (on `AdvertisingAd`, constants only) of a live ad of `network`
 * that waits for billing. The partial index `AdvertisingAd_*_billing_hold_idx`
 * is defined with the same text, so a query using it is an index probe.
 */
export const buildAdBillingHoldCondition = (
  network: AdvertisingNetwork,
  statuses: { hold: readonly string[] },
): string =>
  `"network" = '${network}' AND "tombstonedAt" IS NULL AND "effectiveStatus" IN (${toSqlLiteralList(statuses.hold)})`

/** SQL text of a live ad of `network` whose status the rules do not know (a billing coverage gap); same index rule. */
export const buildAdBillingUnknownCondition = (
  network: AdvertisingNetwork,
  statuses: { known: readonly string[] },
): string =>
  `"network" = '${network}' AND "tombstonedAt" IS NULL AND ("effectiveStatus" IS NULL OR "effectiveStatus" NOT IN (${toSqlLiteralList(statuses.known)}))`
