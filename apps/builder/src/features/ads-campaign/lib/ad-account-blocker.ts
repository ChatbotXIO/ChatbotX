import {
  type AdAccountBlocker,
  adAccountNotReadyDataSchema,
} from "@chatbotx.io/database/partials"
import { ORPCError } from "@orpc/client"

export const ADS_BLOCKER_MESSAGE_KEYS = {
  noPaymentMethod: "adsCampaign.accountBlocker.noPaymentMethod",
  noAdvertiseAccess: "adsCampaign.accountBlocker.noAdvertiseAccess",
  unsettled: "adsCampaign.accountBlocker.unsettled",
  disabled: "adsCampaign.accountBlocker.disabled",
  inReview: "adsCampaign.accountBlocker.inReview",
  closed: "adsCampaign.accountBlocker.closed",
  unavailable: "adsCampaign.accountBlocker.unavailable",
} as const satisfies Record<AdAccountBlocker, string>

/** Only these two are fixed in Meta's billing page; the others are an account state or a review. */
export const BILLING_BLOCKERS: ReadonlySet<AdAccountBlocker> = new Set([
  "noPaymentMethod",
  "unsettled",
])

/** Meta's billing hub. The per-account form of the link is not documented for ad accounts, so it is not guessed. */
export const META_BILLING_URL = "https://business.facebook.com/billing_hub"

/** The reason of an `adAccountNotReady` answer (a stale screen can still send the request), else null. */
export function adAccountNotReadyReason(
  error: unknown,
): AdAccountBlocker | null {
  if (!(error instanceof ORPCError) || error.code !== "adAccountNotReady") {
    return null
  }
  const data = adAccountNotReadyDataSchema.safeParse(error.data)
  return data.success ? data.data.reason : null
}
