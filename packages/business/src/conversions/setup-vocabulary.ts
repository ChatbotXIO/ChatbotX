import { conversionDestinationClassifications } from "@chatbotx.io/database/partials"
import { z } from "zod"
import type { ConversionDestinationItem } from "./destination-schema"

/**
 * The steps of a destination's setup, in order; also the `step` of the
 * destination URL and the wizard. Zod and constants only, so client code can import it
 * (`@chatbotx.io/business/conversions/setup-vocabulary`).
 */
export const conversionSetupStepKeySchema = z.enum([
  "connect",
  "whenToSend",
  "testSend",
  "live",
  "receiving",
])
export type ConversionSetupStepKey = z.infer<
  typeof conversionSetupStepKeySchema
>

export const conversionSetupStepStatusSchema = z.enum([
  "done",
  "actionNeeded",
  "blocked",
  "waiting",
])
export type ConversionSetupStepStatus = z.infer<
  typeof conversionSetupStepStatusSchema
>

export const conversionClassificationSchema = z.enum(
  conversionDestinationClassifications,
)
export type ConversionClassification = z.infer<
  typeof conversionClassificationSchema
>

export const conversionSetupReasonCodeSchema = z.enum([
  "notConnected",
  "reconnect",
  "channelUnsupported",
  "whatsappNotConfigured",
  "connectFailed",
  "noSendingSource",
  "neverTested",
  "testFailed",
  "testModeOn",
  "waitingFirstEvent",
  "highFailureRate",
])
export type ConversionSetupReasonCode = z.infer<
  typeof conversionSetupReasonCodeSchema
>

export const conversionSetupFixActionSchema = z.enum([
  "connect",
  "reconnect",
  "retryConnect",
  "notifyAdmin",
  "addRule",
  "sendTest",
  "turnOffTestMode",
  "viewEvents",
])
export type ConversionSetupFixAction = z.infer<
  typeof conversionSetupFixActionSchema
>

/**
 * The one place severity is decided. `null` never classifies a destination
 * (a test send is recommended, not required). The SQL in
 * `conversion-destination/repository.ts` mirrors this table and
 * `deriveClassification`; the parity test runs both on the same rows.
 */
export const reasonClassification = {
  reconnect: "needsAttention",
  connectFailed: "needsAttention",
  testModeOn: "setupNotFinished",
  highFailureRate: "needsAttention",
  testFailed: "needsAttention",
  noSendingSource: "setupNotFinished",
  waitingFirstEvent: "waiting",
  notConnected: "notConnected",
  channelUnsupported: "unavailable",
  whatsappNotConfigured: "unavailable",
  neverTested: null,
} as const satisfies Record<
  ConversionSetupReasonCode,
  ConversionClassification | null
>

/** Destinations one Overview can be narrowed to (each is resolved once, in parallel). Client-safe: a constant only. */
export const MAX_OVERVIEW_DESTINATIONS = 50

export type DestinationSetup = ConversionDestinationItem["setup"]

export type MetaSetup = Extract<
  DestinationSetup,
  { steps: { fixAction: unknown }[] }
>

/** A Meta destination's setup (steps with fix actions), as opposed to Google Ads' read-only list. */
export const isMetaSetup = (setup: DestinationSetup): setup is MetaSetup =>
  setup.steps.every((step) => "fixAction" in step)

/**
 * The reason behind a destination's classification: the first step whose
 * reason maps to that classification (`reasonClassification` above), so the
 * label and the counts cannot disagree.
 */
export function classifyingReason(
  setup: DestinationSetup,
): ConversionSetupReasonCode | null {
  if (!isMetaSetup(setup)) {
    return null
  }
  const step = setup.steps.find(
    ({ reasonCode }) =>
      reasonCode !== null &&
      reasonClassification[reasonCode] === setup.classification,
  )
  return step?.reasonCode ?? null
}

/**
 * Whether the destination holds a Conversions API connection (working or needing
 * a reconnect), from the setup steps a list row carries: a failed first connect,
 * an unsupported login type and a missing platform app are not one.
 */
export const hasConnection = (setup: DestinationSetup): boolean =>
  isMetaSetup(setup) &&
  setup.steps.some(
    ({ key, status, reasonCode }) =>
      key === "connect" && (status === "done" || reasonCode === "reconnect"),
  )

/**
 * Whether the destination can send now: its connection is working. A destination
 * that needs a reconnect, failed to connect or has an unsupported login is not.
 */
export const isConnected = (setup: DestinationSetup): boolean =>
  isMetaSetup(setup) &&
  setup.steps.some(({ key, status }) => key === "connect" && status === "done")
