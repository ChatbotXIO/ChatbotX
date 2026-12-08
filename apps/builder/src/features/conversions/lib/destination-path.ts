import { destinationKeySchema } from "@chatbotx.io/business/conversions/destination-key"
import {
  type ConversionSetupStepKey,
  conversionSetupStepKeySchema,
} from "@chatbotx.io/business/conversions/setup-vocabulary"

/** Client-safe: shared by the integration card, the inbox popover, the OAuth return and the Conversions pages. */
export const conversionsBasePath = (workspaceId: string): string =>
  `/space/${workspaceId}/conversions`

/**
 * The Destinations page, optionally opened on one destination (its drawer) or,
 * with `step`, on the setup wizard at that step.
 */
export function conversionsDestinationPath(
  workspaceId: string,
  destinationKey?: string,
  options: { step?: ConversionSetupStepKey; classification?: string } = {},
): string {
  const params = new URLSearchParams()
  if (destinationKey) {
    params.set("destination", destinationKey)
    if (options.step) {
      params.set("step", options.step)
    }
  }
  if (options.classification) {
    params.set("classification", options.classification)
  }
  const query = params.toString()
  return `${conversionsBasePath(workspaceId)}/destinations${query ? `?${query}` : ""}`
}

/** An invalid `destination` or `step` query value is ignored, never an error. */
export function parseDestinationDeepLink(params: {
  destination?: string | null
  step?: string | null
}): { destinationKey: string | null; step: ConversionSetupStepKey | null } {
  const destination = destinationKeySchema.safeParse(params.destination)
  const step = conversionSetupStepKeySchema.safeParse(params.step)
  return {
    destinationKey: destination.success ? destination.data : null,
    step: destination.success && step.success ? step.data : null,
  }
}

/** The sections of the Sources page; the URL carries the open one. */
export const SOURCE_SECTIONS = [
  "autoSend",
  "imports",
  "other",
  "settings",
] as const
export type SourceSection = (typeof SOURCE_SECTIONS)[number]
