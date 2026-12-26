import type { AdAccountDetails } from "@chatbotx.io/integration-facebook-ads"
import { getCachedMessagingAdAccountDetails } from "../messaging-ads-connection"
import { adAccountBlockerOf } from "./account-blocker"

/** An ad account's details with what stops it from running a new ad (null when nothing does), for the wizard and for API callers. */
export async function getMessagingAdAccountDetailsWithBlocker(
  input: Parameters<typeof getCachedMessagingAdAccountDetails>[0],
) {
  const details: AdAccountDetails =
    await getCachedMessagingAdAccountDetails(input)
  return { ...details, blocker: adAccountBlockerOf(details) }
}
