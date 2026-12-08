import type {
  ConversionDestinationDetails,
  ConversionDestinationItem,
  ConversionDestinationKind,
} from "@chatbotx.io/business"
import { destinationKindByChannel } from "@chatbotx.io/business/conversions/destination-key"
import {
  type ConversionClassification,
  type ConversionSetupFixAction,
  type ConversionSetupReasonCode,
  type ConversionSetupStepKey,
  classifyingReason,
  type DestinationSetup,
  isMetaSetup,
  type MetaSetup,
} from "@chatbotx.io/business/conversions/setup-vocabulary"
import type { ConversionsNeed } from "./access"

/** Classifications in the order the status strip and the chips list them. */
export const CLASSIFICATION_ORDER = [
  "ready",
  "needsAttention",
  "setupNotFinished",
  "waiting",
  "notConnected",
  "unavailable",
] as const satisfies readonly ConversionClassification[]

export const classificationLabelKey = {
  ready: "conversions.status.ready",
  needsAttention: "conversions.status.needsAttention",
  setupNotFinished: "conversions.status.setupNotFinished",
  waiting: "conversions.status.waiting",
  notConnected: "conversions.status.notConnected",
  unavailable: "conversions.status.unavailable",
} as const satisfies Record<ConversionClassification, string>

/** What the seller reads for one reason: a plain outcome, never a code. */
export const reasonLabelKey = {
  notConnected: "conversions.status.notConnected",
  reconnect: "conversions.outcome.reconnect",
  channelUnsupported: "conversions.outcome.channelUnsupported",
  whatsappNotConfigured: "conversions.outcome.whatsappNotConfigured",
  connectFailed: "conversions.outcome.connectFailed",
  noSendingSource: "conversions.outcome.noSendingSource",
  neverTested: "conversions.outcome.neverTested",
  testFailed: "conversions.outcome.testFailed",
  testModeOn: "conversions.outcome.testModeOn",
  waitingFirstEvent: "conversions.status.waiting",
  highFailureRate: "conversions.outcome.highFailureRate",
} as const satisfies Record<ConversionSetupReasonCode, string>

/** Tailwind classes of the status dot, per classification (semantic colour: red = events lost). */
export const classificationDotClass = {
  ready: "bg-emerald-500",
  needsAttention: "bg-destructive",
  setupNotFinished: "bg-amber-500",
  waiting: "bg-sky-500",
  notConnected: "bg-muted-foreground/50",
  unavailable: "bg-muted-foreground/50",
} as const satisfies Record<ConversionClassification, string>

/** Badge colours per classification (the dialog's status badge; same dot colours as the list). */
export const classificationBadgeClass = {
  ready: "border-emerald-200 bg-emerald-50 text-emerald-700",
  needsAttention: "border-destructive/30 bg-destructive/10 text-destructive",
  setupNotFinished: "border-amber-200 bg-amber-50 text-amber-700",
  waiting: "border-sky-200 bg-sky-50 text-sky-700",
  notConnected: "border-border bg-muted text-muted-foreground",
  unavailable: "border-border bg-muted text-muted-foreground",
} as const satisfies Record<ConversionClassification, string>

/**
 * Whether Disconnect applies: the destination is connected (or needs a
 * reconnect) and can have a Conversions API at all. Read from the connection
 * itself (`connectionMethod` is null exactly while it is not connected), not from
 * the setup reason: a failed first connect is `connectFailed`, yet there is
 * nothing to disconnect.
 */
export const canDisconnectDestination = (
  destination: Pick<ConversionDestinationItem, "channel" | "details" | "setup">,
): boolean =>
  destination.channel !== null &&
  destination.details?.connectionMethod != null &&
  !(
    isMetaSetup(destination.setup) &&
    destination.setup.steps.some(
      ({ key, reasonCode }) =>
        key === "connect" && reasonCode === "channelUnsupported",
    )
  )

/** The plain status label key of a destination. */
export function statusLabelKey(setup: DestinationSetup): string {
  const reason = classifyingReason(setup)
  return reason
    ? reasonLabelKey[reason]
    : classificationLabelKey[setup.classification]
}

/** The step a status fix opens the wizard at: the step of the classifying reason, else the first unfinished one. */
export function fixStepOf(
  setup: DestinationSetup,
): ConversionSetupStepKey | null {
  if (!isMetaSetup(setup)) {
    return null
  }
  const reason = classifyingReason(setup)
  return (
    setup.steps.find((step) => reason !== null && step.reasonCode === reason)
      ?.key ?? setup.stage
  )
}

/** Concrete kind of a destination, for rows ("Messenger Page · Shop A"). */
export const destinationKindOf = (
  item: Pick<ConversionDestinationItem, "channel">,
): ConversionDestinationKind =>
  item.channel ? destinationKindByChannel[item.channel] : "googleAdsAccount"

export const fixActionLabelKey = {
  connect: "actions.connect",
  reconnect: "conversions.fix.reconnect",
  retryConnect: "conversions.fix.retryConnect",
  notifyAdmin: "conversions.fix.notifyAdmin",
  addRule: "conversions.fix.addRule",
  sendTest: "conversions.fix.sendTest",
  turnOffTestMode: "conversions.fix.turnOffTestMode",
  viewEvents: "conversions.fix.viewEvents",
} as const satisfies Record<ConversionSetupFixAction, string>

/** What a member needs to take each fix; null: anyone who can read Conversions (it only opens a page or explains). */
export const fixActionNeed = {
  connect: "admin",
  reconnect: "admin",
  retryConnect: "admin",
  turnOffTestMode: "admin",
  notifyAdmin: null,
  addRule: "write",
  sendTest: "write",
  viewEvents: null,
} as const satisfies Record<ConversionSetupFixAction, ConversionsNeed | null>

/** The one fix button of a destination: the fix action of the step that classifies it. */
export function fixActionOf(
  setup: DestinationSetup,
): ConversionSetupFixAction | null {
  if (!isMetaSetup(setup)) {
    return null
  }
  const reason = classifyingReason(setup)
  return (
    setup.steps.find((step) => reason !== null && step.reasonCode === reason)
      ?.fixAction ?? null
  )
}

/** One line of help for delivery problems and test-mode cleanup; null where the status label says it all. */
export const reasonHelpKey = {
  notConnected: null,
  reconnect: "conversions.reasonHelp.reconnect",
  channelUnsupported: null,
  whatsappNotConfigured: null,
  connectFailed: "conversions.reasonHelp.connectFailed",
  noSendingSource: null,
  neverTested: null,
  testFailed: "conversions.reasonHelp.testFailed",
  testModeOn: "conversions.reasonHelp.testModeOn",
  waitingFirstEvent: null,
  highFailureRate: "conversions.reasonHelp.highFailureRate",
} as const satisfies Record<ConversionSetupReasonCode, string | null>

/** The step a wizard opens at when none is asked for: the first unfinished one, server-derived. */
export function firstUnfinishedStep(
  setup: DestinationSetup,
): ConversionSetupStepKey {
  if (!isMetaSetup(setup)) {
    return "connect"
  }
  return (
    setup.stage ??
    setup.steps.find((step) => step.status !== "done")?.key ??
    "receiving"
  )
}

/** How a connected destination sends, in the drawer and the wizard's Connect step. */
export const connectionMethodLabelKey = {
  facebookLogin: "conversions.drawer.technical.methodFacebookLogin",
  customDataset: "conversions.drawer.technical.methodCustomDataset",
  dedicatedToken: "conversions.drawer.technical.methodDedicatedToken",
  channelLogin: "conversions.drawer.technical.methodChannelLogin",
} as const satisfies Record<
  NonNullable<ConversionDestinationDetails["connectionMethod"]>,
  string
>

export const setupStepLabelKey = {
  connect: "actions.connect",
  whenToSend: "conversions.wizard.steps.whenToSend",
  testSend: "conversions.wizard.steps.testSend",
  live: "conversions.wizard.steps.live",
  receiving: "conversions.wizard.steps.receiving",
} as const satisfies Record<ConversionSetupStepKey, string>

type MetaStep = MetaSetup["steps"][number]

/**
 * How a step reads to the seller: a recommended step that is not done yet (the
 * test send) is a suggestion, never "needs action".
 */
export const stepDisplayStatus = (
  step: Pick<MetaStep, "status" | "required">,
): MetaStep["status"] | "recommended" =>
  !step.required && step.status === "actionNeeded" ? "recommended" : step.status

/** A step's status in words, under its name in the drawer and the wizard. */
export const stepStatusKey = {
  done: "conversions.drawer.stepStatus.done",
  actionNeeded: "conversions.drawer.stepStatus.actionNeeded",
  blocked: "conversions.drawer.stepStatus.blocked",
  waiting: "conversions.drawer.stepStatus.waiting",
  recommended: "conversions.drawer.stepStatus.recommended",
} as const satisfies Record<ReturnType<typeof stepDisplayStatus>, string>
