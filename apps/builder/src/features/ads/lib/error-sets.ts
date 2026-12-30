import { adsConversionRuleErrors } from "@chatbotx.io/business/ads-conversion/errors"
import { metaConversionsErrors } from "@chatbotx.io/business/meta-conversions/error-table"
import type { ErrorMap } from "@orpc/server"
import { destinationNotFoundError } from "@/features/meta-conversions/lib/error-sets"
import {
  declareBusinessErrors,
  possibleErrorsOnCreatingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"

/** A rule names its destination by `destinationKey` or by channel + integration id. */
export const possibleErrorsOnCreatingConversionRule = {
  ...possibleErrorsOnCreatingResource,
  ...destinationNotFoundError,
  ...declareBusinessErrors(metaConversionsErrors, ["destinationRequired"]),
  ...declareBusinessErrors(adsConversionRuleErrors, ["audienceNotSupported"]),
} satisfies ErrorMap

/** An edit built on a stale read (`expectedUpdatedAt`) is a 409; a new `destinationKey` may not exist. */
export const possibleErrorsOnEditingConversionRule = {
  ...possibleErrorsOnMutatingResource,
  ...destinationNotFoundError,
  ...declareBusinessErrors(adsConversionRuleErrors, [
    "ruleVersionConflict",
    "audienceNotSupported",
  ]),
} satisfies ErrorMap

export const possibleErrorsOnTogglingConversionRule = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsConversionRuleErrors, ["ruleVersionConflict"]),
} satisfies ErrorMap

export const possibleErrorsOnSuggestingConversionRules = {
  ...possibleErrorsOnFindingResource,
  ...destinationNotFoundError,
} satisfies ErrorMap
