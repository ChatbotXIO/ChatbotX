/** Lifecycle of an `FacebookLeadAdsLead` row; `legacy` rows were written by the first processor. */
export const adsLeadStates = [
  "received",
  "processing",
  "partial",
  "ready",
  "failed",
  "quarantined",
  "legacy",
] as const
export type AdsLeadState = (typeof adsLeadStates)[number]

/** Where a lead came from: a lead form of a network or a conversation a member turned into a lead. */
export const adsLeadSources = ["form", "conversation"] as const
export type AdsLeadSource = (typeof adsLeadSources)[number]

/** The seller-facing status of a lead. */
export const adsLeadStatuses = [
  "new",
  "inProgress",
  "qualified",
  "converted",
  "lost",
] as const
export type AdsLeadStatus = (typeof adsLeadStatuses)[number]

export const adsLeadFailureClasses = ["retryable", "permanent"] as const
export type AdsLeadFailureClass = (typeof adsLeadFailureClasses)[number]

/** The network of the lead identity `(workspaceId, network, leadgenId)`. */
export const LEGACY_LEAD_NETWORK = "meta"

/** Who accepted a lead delivery at ingress, checked again by the worker against the Page's current binding. */
export type LeadReceiptScope = {
  workspaceId: string
  integrationId: string
  // What the route that authenticated the delivery speaks for: its credential owner (null on the
  // platform route) and its app. The worker re-judges these against the Page's current binding.
  ownerUserId: string | null
  appId: string
  routeFamily: string
  stampedAt: string
}

/** Where a receipt was accepted, kept for the scanner. */
export type AdsLeadRoute = {
  // Absent on a delivery queued by code that predates the stamp (`scopeUnstamped`).
  receiptScope?: LeadReceiptScope
  integrationType: string
  integrationIdentifier: string
  pageId: string
  formId: string
  adgroupId?: string
  adId?: string
  // The lead webhook endpoint that accepted the delivery (networks that post the whole lead).
  endpointId?: string
  scopeUnstamped?: boolean
}

/** What a conversation lead keeps of the ad touch it was made from, so the lead outlives the touch. */
export type AdsLeadConversationRoute = {
  conversation: {
    provider: string | null
    adId: string | null
    campaignId: string | null
    adGroupId: string | null
    clickIdType: string | null
  }
}

/** What each part of the system must support before a capability is used (see the rollout controller). */
export type AdsLeadCapabilities = {
  receiptAcceptance: number
  processing: number
  maintenance: number
}

export const INITIAL_ADS_LEAD_CAPABILITIES: AdsLeadCapabilities = {
  receiptAcceptance: 1,
  processing: 1,
  maintenance: 1,
}

export const adsLeadRolloutModes = ["legacy", "receipts"] as const
export type AdsLeadRolloutMode = (typeof adsLeadRolloutModes)[number]

/** The steps of a lead's journey a network can be told about. */
export const adsLeadSignalStages = ["new", "qualified", "converted"] as const
export type AdsLeadSignalStage = (typeof adsLeadSignalStages)[number]

/**
 * Where a signal stands. `pending` waits out the undo hold, `claimed` means a sender owns it
 * (the stage is now used up), `handedOff` means the network's own sender holds it, `cancelled`
 * is "never happened" (an undone status change).
 */
export const adsLeadSignalStates = [
  "pending",
  "cancelled",
  "claimed",
  "handedOff",
  "sent",
  "failed",
  "skipped",
  "expired",
] as const
export type AdsLeadSignalState = (typeof adsLeadSignalStates)[number]

/**
 * What a seller picked for one stage of one ad account: the conversion action it is reported to
 * and the Google Ads account that owns the action when it was picked (a signal is judged against
 * it, so a later switch of that account stops sends until the choice is saved again).
 */
export type AdsLeadSignalStageChoice = {
  conversionActionId: string
  conversionCustomerId: string
}

/** Which stages one ad account reports, and where; a stage that is absent is not sent. */
export type AdsLeadSignalStageChoices = Partial<
  Record<AdsLeadSignalStage, AdsLeadSignalStageChoice>
>

/**
 * Where a signal goes, frozen when it is made: the action and the Google Ads accounts it was
 * judged against, so a reconnect to another account later cannot change what an old signal is.
 */
export type AdsLeadSignalDestinationTarget = {
  conversionActionId: string
  customerId: string
  conversionCustomerId: string
}

/**
 * Why a signal is not (or not yet) sent, as a plain category: never a vendor code or text. The
 * screens turn each into a sentence and, where there is one, a fix.
 */
export const adsLeadSignalReasons = [
  // The lead came without a click id, so the network cannot match it.
  "noClickId",
  // Past the time a network accepts it.
  "tooOld",
  // The ad account is not connected, or was reconnected as another one.
  "needsReconnect",
  "accountChanged",
  // The conversion action is gone, switched off, or cannot receive conversions.
  "actionUnavailable",
  "consentInvalid",
  "invalidValue",
  // The network took the request and then refused the conversion.
  "rejected",
  "erased",
  "testLead",
  // Waiting: sending is paused or the network's budget is used up for now.
  "paused",
  "waitingForBudget",
  "temporaryError",
] as const
export type AdsLeadSignalReason = (typeof adsLeadSignalReasons)[number]
