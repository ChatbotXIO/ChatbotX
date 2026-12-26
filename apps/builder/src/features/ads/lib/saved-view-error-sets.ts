import { adsSavedViewErrors } from "@chatbotx.io/business/ads-saved-view/errors"
import {
  declareBusinessErrors,
  possibleErrorsOnDeletingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"

/** The failures of the saved-view operations, shared by the public API and its builder twins. */
export const savedViewSaveErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsSavedViewErrors, [
    "notFound",
    "nameTaken",
    "manageRequired",
    "incomplete",
    "changed",
    "personalNeedsMember",
  ]),
}
export const savedViewDeleteErrors = {
  ...possibleErrorsOnDeletingResource,
  ...declareBusinessErrors(adsSavedViewErrors, ["notFound", "manageRequired"]),
}
