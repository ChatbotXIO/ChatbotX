import type {
  AdsLeadState,
  AdsLeadStatus,
} from "@chatbotx.io/database/partials"
import { ORPCError } from "@orpc/client"

/** The translation key of each status, one place for the filter, the row and the sheet. */
export const LEAD_STATUS_KEY = {
  new: "ads.leads.status.new",
  inProgress: "ads.leads.status.inProgress",
  qualified: "ads.leads.status.qualified",
  converted: "ads.leads.status.converted",
  lost: "ads.leads.status.lost",
} as const satisfies Record<AdsLeadStatus, string>

/** What a lead that is not `ready` yet (or never will be) says about itself. */
export const LEAD_STATE_KEY = {
  received: "ads.leads.state.received",
  processing: "ads.leads.state.processing",
  partial: "ads.leads.state.partial",
  failed: "ads.leads.state.failed",
  quarantined: "ads.leads.state.quarantined",
  legacy: "ads.leads.state.legacy",
} as const satisfies Partial<Record<AdsLeadState, string>>

export const LEAD_NETWORK_KEY = {
  meta: "ads.leads.network.meta",
  google: "ads.leads.network.google",
  tiktok: "ads.leads.network.tiktok",
  none: "ads.leads.network.none",
} as const

/** A history row whose status did not move: the lead's value was changed (the first row of a lead has no `fromStatus`). */
export const isLeadValueChange = (change: {
  fromStatus: string
  toStatus: string
}) => change.fromStatus !== "" && change.fromStatus === change.toStatus

/** The service refuses a change of a lead the receipt engine does not own: `legacy` (the old processor's) and `quarantined`. */
export const isLeadChangeable = (lead: {
  state: AdsLeadState
  erased: boolean
}) => !lead.erased && lead.state !== "legacy" && lead.state !== "quarantined"

const ERROR_KEY_BY_CODE = {
  adsLeadsBackfillPending: "ads.leads.errors.backfillPending",
  adsLeadStale: "ads.leads.errors.stale",
  adsLeadErased: "ads.leads.errors.erased",
  adsLeadNotMutable: "ads.leads.errors.notMutable",
  adsLeadReceiptsNotEnabled: "ads.leads.errors.receiptsNotEnabled",
  adsLeadsDisabled: "ads.leads.errors.disabled",
  adsLeadRecoveryCoolingDown: "ads.leads.errors.recoveryCoolingDown",
  adsLeadExportNotReady: "ads.leads.errors.exportNotReady",
  adsLeadCapabilityRefused: "ads.leads.errors.capabilityRefused",
  adsLeadGoogleNotConnected: "ads.leads.errors.googleNotConnected",
  adsLeadEndpointExists: "ads.leads.errors.endpointExists",
  adsLeadEndpointNotFound: "ads.leads.errors.endpointNotFound",
  adsLeadIdempotencyKeyReused: "ads.leads.errors.generic",
  adsLeadFormsPageNotFound: "ads.leads.errors.formsPageNotFound",
  adsLeadFormNotFound: "ads.leads.errors.formNotFound",
  adsLeadFormsReconnect: "ads.leads.errors.formsReconnect",
  adsLeadFormsTermsNotAccepted: "ads.leads.errors.formsTermsNotAccepted",
  adsLeadFormsRateLimited: "ads.leads.errors.formsRateLimited",
  adsLeadFormsUnavailable: "ads.leads.errors.formsUnavailable",
  adsLeadFormInvalid: "ads.leads.errors.formInvalid",
  adsLeadFormNameExists: "ads.leads.errors.formNameExists",
  adsLeadFormCreateUnconfirmed: "ads.leads.errors.formCreateUnconfirmed",
  adsLeadTestLeadExists: "ads.leads.errors.testLeadExists",
  adsLeadTestLeadNotFound: "ads.leads.errors.testLeadNotFound",
  notFound: "ads.leads.errors.notFound",
  adsLeadSignalNetworkNotAvailable:
    "ads.leadSignals.errors.networkNotAvailable",
  adsLeadSignalAccountNotConnected:
    "ads.leadSignals.errors.accountNotConnected",
  adsLeadSignalActionNotUsable: "ads.leadSignals.errors.actionNotUsable",
  adsLeadSignalSameActionForStages:
    "ads.leadSignals.errors.sameActionForStages",
  adsLeadSignalNoClickToTest: "ads.leadSignals.errors.noClickToTest",
  adsLeadSignalNotFound: "ads.leads.errors.notFound",
  adsLeadSignalNotRetryable: "ads.leads.errors.generic",
  adsLeadSignalTooOld: "ads.leads.errors.generic",
  adsLeadSignalLeadErased: "ads.leads.errors.erased",
  adsLeadSignalStageNotSupported: "ads.leads.errors.generic",
  adsLeadSignalStageNotSet: "ads.leads.errors.generic",
} as const

type KnownCode = keyof typeof ERROR_KEY_BY_CODE

const isKnownCode = (code: string): code is KnownCode =>
  Object.hasOwn(ERROR_KEY_BY_CODE, code)

/** The code of a failed lead call, when it has one. */
export const leadErrorCode = (error: unknown): string | undefined =>
  error instanceof ORPCError ? error.code : undefined

/** The translation key for a lead error code: its own message for a known code, else the generic one. */
export const leadErrorKeyOfCode = (
  code: string | undefined,
): (typeof ERROR_KEY_BY_CODE)[KnownCode] | "ads.leads.errors.generic" =>
  code && isKnownCode(code)
    ? ERROR_KEY_BY_CODE[code]
    : "ads.leads.errors.generic"

/** The translation key for a failed lead call. */
export const leadErrorKey = (error: unknown) =>
  leadErrorKeyOfCode(leadErrorCode(error))

const nextDay = (day: Date) => {
  const next = new Date(day)
  next.setDate(next.getDate() + 1)
  return next
}

/** The submitted-time bounds of a filter given as days (`YYYY-MM-DD`, local time): the first day from its start, the last day included. */
export const dayRangeToBounds = (input: {
  from: string | null
  to: string | null
}): { submittedFrom?: Date; submittedTo?: Date } => {
  const parse = (day: string | null) => {
    const date = day ? new Date(`${day}T00:00:00`) : null
    return date && !Number.isNaN(date.getTime()) ? date : undefined
  }
  const start = parse(input.from)
  const end = parse(input.to)
  return {
    submittedFrom: start,
    submittedTo: end ? nextDay(end) : undefined,
  }
}

const TRAILING_ZEROS = /\.?0+$/

/** A stored decimal as a person types it: `1250000.500000` → `1250000.5`, `10.000000` → `10` (the column keeps six places). */
export const trimLeadValue = (value: string): string =>
  value.includes(".") ? value.replace(TRAILING_ZEROS, "") : value

/** A history status in words; a status this build does not know shows as stored. */
export const isKnownLeadStatus = (
  status: string,
): status is keyof typeof LEAD_STATUS_KEY => status in LEAD_STATUS_KEY

/** The list's retry rule: a refusal that will answer the same on retry (backfill still running, no permission) is shown at once. */
export const shouldRetryLeadRead = (failureCount: number, error: unknown) => {
  const code = leadErrorCode(error)
  return (
    code !== "adsLeadsBackfillPending" &&
    code !== "FORBIDDEN" &&
    failureCount < 3
  )
}
