import { adsAttentionErrors } from "@chatbotx.io/business/ads-attention/errors"
import { adsSyncErrors } from "@chatbotx.io/business/ads-sync/errors"
import {
  declareBusinessErrors,
  possibleErrorsOnListingWithCursor,
  possibleErrorsOnReadingMessagingAds,
} from "@/lib/orpc/orpc-error-helper"

/** The failures of `ads.listAttention`, shared by the public API and its builder twin. */
export const listAttentionErrors = possibleErrorsOnListingWithCursor

/**
 * The failures of `ads.checkAdAccount`, shared by the public API and its
 * builder twin: the Meta read's (reconnect, a Graph refusal) plus the account
 * and connection the check could not find.
 */
export const checkAdAccountErrors = {
  ...possibleErrorsOnReadingMessagingAds,
  ...declareBusinessErrors(adsAttentionErrors, [
    "adAccountConnectionIncomplete",
    "invalidAdAccountId",
    "adAccountNoConnection",
    "adAccountListUnavailable",
  ]),
  ...declareBusinessErrors(adsSyncErrors, ["adAccountNotSynced"]),
}
