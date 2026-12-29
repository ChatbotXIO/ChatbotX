import type { AdAccountBlocker } from "@chatbotx.io/database/partials"
import type { AdAccountDetails } from "@chatbotx.io/integration-facebook-ads"
import { ACCOUNT_STATUS_BY_PROVIDER_CODE } from "../ads-analytics/account-status"

/**
 * Meta's Ad Account reference
 * (https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account):
 * ads "can be running or in review only if the ad account status is in 1 -
 * active, 8 - pending settlement, 9 - in grace period".
 */
const BLOCKER_BY_ACCOUNT_STATUS = {
  active: null,
  pendingSettlement: null,
  inGracePeriod: null,
  disabled: "disabled",
  unsettled: "unsettled",
  pendingReview: "inReview",
  pendingClosure: "closed",
  closed: "closed",
  other: "unavailable",
} as const satisfies Record<string, AdAccountBlocker | null>

/**
 * Meta's "Ad Account, Assigned Users" reference
 * (https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account/assigned_users):
 * ADVERTISE is "create ads using the funding source associated with the ad
 * account"; MANAGE (admin) includes it. ANALYZE alone only runs reports.
 */
const ADVERTISE_TASKS: ReadonlySet<string> = new Set(["ADVERTISE", "MANAGE"])

type BlockerInput = Pick<AdAccountDetails, "accountStatus" | "userTasks"> & {
  /** Unknown (not a boolean) never blocks: only a read that said `false` does. */
  hasPaymentMethod?: boolean
}

/** True or false from Meta's `user_tasks`; undefined when Meta did not send it. */
function canAdvertiseOf(userTasks: readonly string[] | undefined) {
  return userTasks?.some((task) => ADVERTISE_TASKS.has(task))
}

/**
 * What stops a new ad on this ad account, or null when it can run ads.
 *
 * No advertise access: a user with ANALYZE alone cannot create ads on the
 * account, and Meta does not send `funding_source` to them (seen live
 * 2026-12-25), so that missing field is never read as "no payment method".
 *
 * No payment method: Meta documents `funding_source` as "if the account does
 * not have a payment method it will still be possible to create ads but these
 * ads will get no delivery". Creating a partnership ad on such an account
 * failed with a payment-method error when we tried it live, so it is treated
 * as a blocker even though Meta's docs say creation is allowed. It counts
 * only when `user_tasks` confirms the user may advertise; without `user_tasks`
 * the payment method is unknown and never blocks.
 */
export function adAccountBlockerOf(
  details: BlockerInput,
): AdAccountBlocker | null {
  const status =
    ACCOUNT_STATUS_BY_PROVIDER_CODE[details.accountStatus] ?? "other"
  const blocker = BLOCKER_BY_ACCOUNT_STATUS[status]
  if (blocker) {
    return blocker
  }
  const canAdvertise = canAdvertiseOf(details.userTasks)
  if (canAdvertise === false) {
    return "noAdvertiseAccess"
  }
  // Owner decision 12 (out/plan/ads-stage-2-sync-alerts-plan.md §8): for a
  // user with ADVERTISE or MANAGE, an absent `funding_source` stays a blocker,
  // although Meta does not promise that absence always means "no payment
  // method": a partnership ad create on such an account failed live with a
  // payment-method error (2026-12-25).
  return canAdvertise && details.hasPaymentMethod === false
    ? "noPaymentMethod"
    : null
}

/**
 * The payment method as durable attention may record it (`paymentBlocker`):
 * missing only when confirmed, the same rule as `noPaymentMethod` above (the
 * user may advertise and Meta sent no `funding_source`); present when the
 * user may advertise and it was sent; unknown otherwise (an account status
 * that already blocks ads, no `user_tasks`, or a user Meta hides the field
 * from), which never opens or resolves anything.
 */
export function judgePaymentMethod(
  details: Pick<
    BlockerInput,
    "accountStatus" | "userTasks" | "hasPaymentMethod"
  >,
): "missing" | "present" | "unknown" {
  // Meta leaves `funding_source` out for an account that cannot run ads
  // (disabled, closed, in review...), so its absence there says nothing about
  // the payment method; the account status already carries the problem.
  const status =
    ACCOUNT_STATUS_BY_PROVIDER_CODE[details.accountStatus] ?? "other"
  if (BLOCKER_BY_ACCOUNT_STATUS[status] || !canAdvertiseOf(details.userTasks)) {
    return "unknown"
  }
  if (details.hasPaymentMethod === false) {
    return "missing"
  }
  return details.hasPaymentMethod === true ? "present" : "unknown"
}
