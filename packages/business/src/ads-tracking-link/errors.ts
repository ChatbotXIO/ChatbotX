import { ChatbotXException } from "../errors"

/** Every failure the tracking-link and cost-entry operations throw, by code. */
export const adsTrackingLinkErrors = {
  trackingLinkNotFound: {
    code: "notFound",
    status: 404,
    message: "Tracking link not found",
  },
  costEntryNotFound: {
    code: "notFound",
    status: 404,
    message: "Cost entry not found",
  },
  inboxNotFound: {
    code: "notFound",
    status: 404,
    message: "Inbox not found",
  },
  channelUnsupported: {
    code: "trackingLinkChannelUnsupported",
    status: 422,
    message:
      "This channel cannot carry a tracking link. Use a Messenger, Instagram, WhatsApp, Telegram, LINE or Zalo inbox that has its page, account, number or bot name.",
  },
  telegramNeedsBot: {
    code: "trackingLinkTelegramNeedsBot",
    status: 422,
    message:
      "A Telegram Ads ad can only link to a Telegram bot: choose a Telegram inbox.",
  },
  greetingNeedsZalo: {
    code: "trackingLinkGreetingNeedsZalo",
    status: 422,
    message:
      "A greeting is only for a link to a Zalo inbox: leave it out for any other channel.",
  },
  nameTaken: {
    code: "trackingLinkNameTaken",
    status: 409,
    message: "Another tracking link already has this name",
  },
  tooManyLinks: {
    code: "trackingLinkLimit",
    status: 409,
    message: "This workspace has reached the tracking link limit",
  },
  invalidDates: {
    code: "costEntryInvalidDates",
    status: 422,
    message:
      "The dates are not valid: `toDate` must be on or after `fromDate`, at most 366 days later.",
  },
  invalidAmount: {
    code: "costEntryInvalidAmount",
    status: 422,
    message:
      "The amount is not valid: a positive number with at most the currency's decimals.",
  },
  overlap: {
    code: "costEntryOverlap",
    status: 409,
    message:
      "A cost entry of this tracking link already covers one of these days. Delete it first, or choose other days.",
  },
  currencyMismatch: {
    code: "costEntryCurrencyMismatch",
    status: 409,
    message:
      "This tracking link's cost is entered in another currency. Two currencies are never added up: use the same currency.",
  },
} as const

export const adsTrackingLinkException = (
  key: keyof typeof adsTrackingLinkErrors,
): ChatbotXException => {
  const { code, status, message } = adsTrackingLinkErrors[key]
  return new ChatbotXException(message, code, status)
}
