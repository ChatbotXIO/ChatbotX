import type { MessagingAdChannel } from "@chatbotx.io/database/partials"

/** Query param naming the account whose ads box opens (without it the page is the list). */
export const MESSAGING_ADS_TOOL_INTEGRATION_PARAM = "integration"

/** Query param carrying the channel: the list's filter and, with `integration`, the account's channel. */
export const MESSAGING_ADS_TOOL_CHANNEL_PARAM = "channel"

/** Route the Click to Message Ads page lives at, below `/space/{workspaceId}/`. */
const MESSAGING_ADS_TOOL_ROUTE = "ads/click-to-message"

/** Single source for every link to the Click to Message Ads page (list or one account): the Tools card, the list rows, the old-URL redirects and the OAuth connect return path. */
export function buildMessagingAdsToolPath(input: {
  workspaceId: string
  channel?: MessagingAdChannel
  integrationId?: string
}): string {
  const path = `/space/${input.workspaceId}/${MESSAGING_ADS_TOOL_ROUTE}`
  if (!input.channel) {
    return path
  }
  const params = new URLSearchParams()
  params.set(MESSAGING_ADS_TOOL_CHANNEL_PARAM, input.channel)
  if (input.integrationId) {
    params.set(MESSAGING_ADS_TOOL_INTEGRATION_PARAM, input.integrationId)
  }
  return `${path}?${params.toString()}`
}

/** Link from an account's dashboard hint (`adsCampaign.box.emptyDashboardNote`) to the Ads Overview filtered to its channel and inbox. */
export function buildMessagingAdsDashboardPath(input: {
  workspaceId: string
  channel: MessagingAdChannel
  inboxId: string
}): string {
  const params = new URLSearchParams({
    channel: input.channel,
    inboxIds: input.inboxId,
  })
  return `/space/${input.workspaceId}/ads/overview?${params.toString()}`
}
