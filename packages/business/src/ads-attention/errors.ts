import { ChatbotXException } from "../errors"

/** Every failure the "Needs attention" list and the ad account check throw, by code. */
export const adsAttentionErrors = {
  invalidCursor: {
    code: "invalidCursor",
    status: 400,
    message: "The cursor is invalid. Start again without a cursor.",
  },
  adAccountConnectionIncomplete: {
    code: "adAccountConnectionIncomplete",
    status: 400,
    message:
      "Send `channel` and `integrationId` together (Meta only), or neither to check through the first channel connection that lists the account.",
  },
  invalidAdAccountId: {
    code: "invalidAdAccountId",
    status: 400,
    message:
      "This is not an ad account id of the network: Meta ids look like `act_<digits>`, Google customer ids and TikTok advertiser ids are digits only (as in `ads.getSyncHealth`).",
  },
  adAccountNoConnection: {
    code: "adAccountNoConnection",
    status: 409,
    message:
      "No channel connection of this workspace lists this Meta ad account, and ads are created through one. Connect Ads on a Messenger, Instagram or WhatsApp channel that can see the account (`ads.checkCampaignPrerequisites`), or pass `channel` and `integrationId`.",
  },
  adAccountListUnavailable: {
    code: "adAccountListUnavailable",
    status: 503,
    message:
      "A channel connection's list of Meta ad accounts could not be read in full right now, so the connection that lists this account is not known yet. Retry in a minute, or pass `channel` and `integrationId`.",
  },
} as const

export const adsAttentionException = (
  key: keyof typeof adsAttentionErrors,
): ChatbotXException => {
  const { code, status, message } = adsAttentionErrors[key]
  return new ChatbotXException(message, code, status)
}
