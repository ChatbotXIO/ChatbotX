import { adsSyncErrors } from "@chatbotx.io/business/ads-sync/errors"
import { z } from "zod"
import {
  declareBusinessErrors,
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"

const retryAfterDataSchema = z.object({
  retryAfterSeconds: z
    .number()
    .int()
    .positive()
    .describe("Seconds to wait before asking again."),
})

/** A refusal that says when to ask again: declared with its `data`, which `forwardsErrorData` lets through. */
const declareRetryAfterError = (
  key: "syncCooldown" | "syncInProgress" | "rediscoveryCooldown",
) => {
  const { code, status, message } = adsSyncErrors[key]
  return { [code]: { message, status, data: retryAfterDataSchema } }
}

/** The failures of the ad sync operations, shared by the public API and its builder twins. */
export const syncAdAccountErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsSyncErrors, [
    "syncDisabled",
    "adAccountNotSynced",
    "adAccountNotSyncable",
  ]),
  ...declareRetryAfterError("syncCooldown"),
  ...declareRetryAfterError("syncInProgress"),
}
export const rediscoverAdAccountsErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsSyncErrors, ["syncDisabled", "noAdsConnection"]),
  ...declareRetryAfterError("rediscoveryCooldown"),
}
export const syncJobErrors = {
  ...possibleErrorsOnFindingResource,
  ...declareBusinessErrors(adsSyncErrors, ["syncJobNotFound"]),
}
export const cancelSyncJobErrors = {
  ...possibleErrorsOnDeletingResource,
  ...declareBusinessErrors(adsSyncErrors, ["syncJobNotFound"]),
  ...declareBusinessErrors(adsSyncErrors, ["syncJobFinished"]),
}
