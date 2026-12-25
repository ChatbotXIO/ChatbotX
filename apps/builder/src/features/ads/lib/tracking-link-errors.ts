import { ORPCError } from "@orpc/client"

/** The codes the tracking-link and cost-entry procedures answer, each with its own message. */
const ERROR_KEY_BY_CODE = {
  trackingLinkChannelUnsupported: "ads.trackingLinks.errors.channelUnsupported",
  trackingLinkTelegramNeedsBot: "ads.trackingLinks.errors.telegramNeedsBot",
  trackingLinkGreetingNeedsZalo: "ads.trackingLinks.errors.greetingNeedsZalo",
  trackingLinkNameTaken: "ads.trackingLinks.errors.nameTaken",
  trackingLinkLimit: "ads.trackingLinks.errors.limit",
  costEntryInvalidDates: "ads.trackingLinks.errors.invalidDates",
  costEntryInvalidAmount: "ads.trackingLinks.errors.invalidAmount",
  costEntryOverlap: "ads.trackingLinks.errors.overlap",
  costEntryCurrencyMismatch: "ads.trackingLinks.errors.currencyMismatch",
} as const

type KnownCode = keyof typeof ERROR_KEY_BY_CODE

const isKnownCode = (code: string): code is KnownCode =>
  Object.hasOwn(ERROR_KEY_BY_CODE, code)

/** The translation key for a failed tracking-link call: its own message for a known code, else the generic one. */
export const trackingLinkErrorKey = (
  error: unknown,
):
  | (typeof ERROR_KEY_BY_CODE)[KnownCode]
  | "ads.trackingLinks.errors.generic" =>
  error instanceof ORPCError && isKnownCode(error.code)
    ? ERROR_KEY_BY_CODE[error.code]
    : "ads.trackingLinks.errors.generic"
