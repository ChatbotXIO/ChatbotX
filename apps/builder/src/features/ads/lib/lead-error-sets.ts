import { adsLeadErrors } from "@chatbotx.io/business/ads-lead/errors"
import { adsLeadSignalErrors } from "@chatbotx.io/business/ads-lead-signal/errors"
import {
  declareBusinessErrors,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"

export const discardQuarantinedLeadErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsLeadErrors, ["notFound", "notQuarantined"]),
}

export const listLeadsErrors = {
  ...possibleErrorsOnListingResource,
  ...declareBusinessErrors(adsLeadErrors, ["backfillPending", "stale"]),
}

export const getLeadErrors = {
  ...possibleErrorsOnFindingResource,
  ...declareBusinessErrors(adsLeadErrors, ["notFound"]),
}

export const changeLeadErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsLeadErrors, [
    "notFound",
    "stale",
    "idempotencyKeyReused",
    "erased",
    "notMutable",
    "capabilityRefused",
  ]),
}

export const createLeadFromContactErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsLeadErrors, [
    "contactNotFound",
    "touchNotFound",
    "receiptsNotEnabled",
    "idempotencyKeyReused",
    "erased",
    "capabilityRefused",
  ]),
}

export const closeLeadErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsLeadErrors, [
    "notFound",
    "notConversation",
    "erased",
  ]),
}

export const eraseLeadErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsLeadErrors, [
    "notFound",
    "contactNotFound",
    "capabilityRefused",
  ]),
}

export const readLeadExportErrors = {
  ...possibleErrorsOnFindingResource,
  ...declareBusinessErrors(adsLeadErrors, ["exportNotFound", "exportNotReady"]),
}

export const exportLeadsErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsLeadErrors, [
    "backfillPending",
    "exportNotFound",
    "exportNotReady",
  ]),
}

export const recoverLeadsErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsLeadErrors, [
    "disabled",
    "receiptsNotEnabled",
    "recoveryCoolingDown",
  ]),
}

export const listLeadWebhookEndpointsErrors = possibleErrorsOnListingResource

export const createLeadWebhookEndpointErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsLeadErrors, [
    "googleNotConnected",
    "endpointExists",
    "capabilityRefused",
  ]),
}

export const changeLeadWebhookEndpointErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsLeadErrors, [
    "endpointNotFound",
    "capabilityRefused",
  ]),
}

const leadFormsMetaErrors = [
  "formsPageNotFound",
  "formsReconnect",
  "formsRateLimited",
  "formsUnavailable",
] as const

export const listLeadFormsErrors = {
  ...possibleErrorsOnListingResource,
  ...declareBusinessErrors(adsLeadErrors, leadFormsMetaErrors),
}

export const getLeadFormErrors = {
  ...possibleErrorsOnFindingResource,
  ...declareBusinessErrors(adsLeadErrors, [
    ...leadFormsMetaErrors,
    "formNotFound",
  ]),
}

export const createLeadFormErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsLeadErrors, [
    ...leadFormsMetaErrors,
    "formsTermsNotAccepted",
    "formInvalid",
    "formNameExists",
    "formCreateUnconfirmed",
  ]),
}

export const archiveLeadFormErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsLeadErrors, [
    ...leadFormsMetaErrors,
    "formNotFound",
  ]),
}

export const createTestLeadErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsLeadErrors, [
    ...leadFormsMetaErrors,
    "formNotFound",
    "formsTermsNotAccepted",
    "formInvalid",
    "testLeadExists",
    "formCreateUnconfirmed",
    "receiptsNotEnabled",
  ]),
}

export const getTestLeadErrors = {
  ...possibleErrorsOnFindingResource,
  ...declareBusinessErrors(adsLeadErrors, [
    ...leadFormsMetaErrors,
    "formNotFound",
  ]),
}

export const deleteTestLeadErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsLeadErrors, [
    ...leadFormsMetaErrors,
    "formNotFound",
    "testLeadNotFound",
  ]),
}

export const listLeadSignalsErrors = possibleErrorsOnListingResource

export const retryLeadSignalErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsLeadSignalErrors, [
    "signalNotFound",
    "signalNotRetryable",
    "signalTooOld",
    "signalLeadErased",
  ]),
}

export const listLeadSignalDestinationsErrors = possibleErrorsOnListingResource

export const setLeadSignalDestinationErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsLeadSignalErrors, [
    "networkNotAvailable",
    "stageNotSupported",
    "accountNotConnected",
    "actionNotUsable",
    "sameActionForStages",
  ]),
}

export const testLeadSignalDestinationErrors = {
  ...possibleErrorsOnMutatingResource,
  ...declareBusinessErrors(adsLeadSignalErrors, [
    "networkNotAvailable",
    "stageNotSet",
    "noClickToTest",
  ]),
}
