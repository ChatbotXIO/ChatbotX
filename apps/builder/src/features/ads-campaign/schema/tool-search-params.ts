import { adsEligibleChannelTypes } from "@chatbotx.io/utils/channel"
import {
  createSearchParamsCache,
  parseAsString,
  parseAsStringLiteral,
} from "nuqs/server"
import {
  MESSAGING_ADS_TOOL_CHANNEL_PARAM,
  MESSAGING_ADS_TOOL_INTEGRATION_PARAM,
} from "../lib/tool-path"

/**
 * URL-driven state of the Click to Message Ads page: `channel` filters the list
 * (an unknown one parses to null: all channels) and, with `integration`, names
 * the account whose ads box opens.
 */
export const messagingAdsToolSearchParamsCache = createSearchParamsCache({
  [MESSAGING_ADS_TOOL_CHANNEL_PARAM]: parseAsStringLiteral(
    adsEligibleChannelTypes.options,
  ),
  [MESSAGING_ADS_TOOL_INTEGRATION_PARAM]: parseAsString.withDefault(""),
})
