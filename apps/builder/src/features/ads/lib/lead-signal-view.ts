import type {
  AdsLeadSignalReason,
  AdsLeadSignalState,
} from "@chatbotx.io/database/partials"

/** What a signal says about itself; a cancelled one never happened and is not shown. */
export const SIGNAL_STATE_KEY = {
  pending: "ads.leadSignals.state.pending",
  claimed: "ads.leadSignals.state.claimed",
  handedOff: "ads.leadSignals.state.handedOff",
  sent: "ads.leadSignals.state.sent",
  failed: "ads.leadSignals.state.failed",
  skipped: "ads.leadSignals.state.skipped",
  expired: "ads.leadSignals.state.expired",
} as const satisfies Partial<Record<AdsLeadSignalState, string>>

export const isShownSignalState = (
  state: AdsLeadSignalState,
): state is keyof typeof SIGNAL_STATE_KEY => state in SIGNAL_STATE_KEY

/** The sentence that says why a signal was not sent, or is waiting; never a vendor code. */
export const SIGNAL_REASON_KEY = {
  noClickId: "ads.leadSignals.reason.noClickId",
  tooOld: "ads.leadSignals.reason.tooOld",
  needsReconnect: "ads.leadSignals.reason.needsReconnect",
  accountChanged: "ads.leadSignals.reason.accountChanged",
  actionUnavailable: "ads.leadSignals.reason.actionUnavailable",
  consentInvalid: "ads.leadSignals.reason.consentInvalid",
  invalidValue: "ads.leadSignals.reason.invalidValue",
  rejected: "ads.leadSignals.reason.rejected",
  erased: "ads.leadSignals.reason.erased",
  testLead: "ads.leadSignals.reason.testLead",
  paused: "ads.leadSignals.reason.paused",
  waitingForBudget: "ads.leadSignals.reason.waitingForBudget",
  temporaryError: "ads.leadSignals.reason.temporaryError",
} as const satisfies Record<AdsLeadSignalReason, string>

export const SIGNAL_NEEDS_KEY = {
  crmDataset: "ads.leadSignals.destinations.needs.crmDataset",
  leadManagementScope: "ads.leadSignals.destinations.needs.leadManagementScope",
} as const

/** What the check of a destination answered when it refused, as a sentence. */
export const SIGNAL_TEST_CODE_KEY = {
  accountNotReady: "ads.leadSignals.destinations.test.accountNotReady",
  needsReauth: "ads.leadSignals.destinations.test.needsReauth",
  legacyUploadNotAllowed:
    "ads.leadSignals.destinations.test.legacyUploadNotAllowed",
  consentInvalid: "ads.leadSignals.destinations.test.consentInvalid",
  rejected: "ads.leadSignals.destinations.test.rejected",
} as const

/** The path of the screen where lead status destinations are set. */
export const leadStatusDestinationsPath = (workspaceId: string): string =>
  `/space/${workspaceId}/conversions/destinations`
