import { type StepType, stepTypes } from "@chatbotx.io/flow-config"
import { GOOGLE_ADS_CHANNEL_VALUES } from "@chatbotx.io/utils/google-click"
import { metaCapiChannelValues } from "@chatbotx.io/utils/meta-capi"

/**
 * The channels each ad-event step can report from. Taken from the platforms'
 * own channel lists, so a channel added there is offered here without an edit.
 * The worker skips the step on any other channel (`unsupportedChannel`).
 */
export const AD_EVENT_STEP_CHANNELS: Partial<
  Record<StepType, readonly string[]>
> = {
  [stepTypes.enum.sendMetaCapiEvent]: metaCapiChannelValues,
  [stepTypes.enum.sendGoogleAdsConversion]: GOOGLE_ADS_CHANNEL_VALUES,
  // Any contact with a phone or email can be matched, not only TikTok chats.
}

/** A node with no specific channel: the step may serve some contacts, never all. */
const isChannelOpen = (channel: string | null | undefined): boolean =>
  !channel || channel === "omnichannel"

/**
 * Whether the Actions menu offers this step on a node of this channel. Any
 * step that is not an ad-event step, and any open (omnichannel or unset)
 * node, keeps every entry.
 */
export function isAdEventStepAvailable(
  stepType: StepType | null | undefined,
  channel: string | null | undefined,
): boolean {
  const channels = stepType ? AD_EVENT_STEP_CHANNELS[stepType] : undefined
  return !channels || isChannelOpen(channel) || channels.includes(channel ?? "")
}

/**
 * What the step's notice says on this node: `unsupported` for a step already
 * placed on a channel it cannot run on (kept, skipped at run time), `partial`
 * on an open node (only contacts of the listed channels are reported), or
 * nothing.
 */
export type AdEventStepChannelNotice =
  | { kind: "unsupported" }
  | { kind: "partial"; channels: readonly string[] }
  | null

export function adEventStepChannelNotice(
  stepType: StepType,
  channel: string | null | undefined,
): AdEventStepChannelNotice {
  const channels = AD_EVENT_STEP_CHANNELS[stepType]
  if (!channels) {
    return null
  }
  if (isChannelOpen(channel)) {
    return { kind: "partial", channels }
  }
  return channels.includes(channel ?? "") ? null : { kind: "unsupported" }
}
