import { adsTrackingLinkErrors } from "@chatbotx.io/business/ads-tracking-link/errors"
import {
  declareBusinessErrors,
  possibleErrorsOnCreatingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"

/** The failures of the tracking-link operations, shared by the public API and its builder twins. */
export const trackingLinkCreateErrors = {
  ...possibleErrorsOnCreatingResource,
  ...declareBusinessErrors(adsTrackingLinkErrors, [
    "inboxNotFound",
    "channelUnsupported",
    "telegramNeedsBot",
    "greetingNeedsZalo",
    "nameTaken",
    "tooManyLinks",
  ]),
}
export const trackingLinkUpdateErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsTrackingLinkErrors, [
    "trackingLinkNotFound",
    "greetingNeedsZalo",
    "nameTaken",
  ]),
}
export const costEntryCreateErrors = {
  ...possibleErrorsOnCreatingResource,
  ...declareBusinessErrors(adsTrackingLinkErrors, [
    "trackingLinkNotFound",
    "invalidDates",
    "invalidAmount",
    "overlap",
    "currencyMismatch",
  ]),
}
export const costEntryListErrors = {
  ...possibleErrorsOnListingResource,
  ...declareBusinessErrors(adsTrackingLinkErrors, ["trackingLinkNotFound"]),
}
