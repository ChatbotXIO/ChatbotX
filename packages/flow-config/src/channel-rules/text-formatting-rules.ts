import { channelTypes } from "@chatbotx.io/utils/channel"
import {
  type TextFormatStyle,
  textFormatStyles,
} from "@chatbotx.io/utils/text-formatting"
import { CHANNEL_FLOW_POLICIES, type TextFormattingSupport } from "./policies"
import { resolveChannelKey } from "./send-text-length-rules"

/** One concrete channel: what it renders, or null when text is sent as typed. */
export interface SingleChannelTextFormatting {
  kind: "single"
  support: TextFormattingSupport | null
}

/**
 * Omnichannel or an unknown channel: the flow can reach any channel, so no
 * single answer applies.
 */
export interface MixedChannelTextFormatting {
  kind: "mixed"
}

export type ChannelTextFormatting =
  | SingleChannelTextFormatting
  | MixedChannelTextFormatting

export const resolveTextFormatting = (
  channel: string | null | undefined,
): ChannelTextFormatting => {
  const key = resolveChannelKey(channel)

  return key === channelTypes.enum.omnichannel
    ? { kind: "mixed" }
    : { kind: "single", support: CHANNEL_FLOW_POLICIES[key].textFormatting }
}

/** What a preview of a channel's text shows: formatted, or markers removed. */
export interface PreviewTextFormatting {
  nestsStyles: boolean
  removedStyles: readonly TextFormatStyle[]
  styles: readonly TextFormatStyle[]
}

/**
 * The styles every channel that formats text renders: what a flow on several
 * channels can count on wherever it is sent.
 */
const COMMON_TEXT_FORMAT_STYLES = textFormatStyles.options.filter((style) =>
  Object.values(CHANNEL_FLOW_POLICIES).every(
    ({ textFormatting }) =>
      !textFormatting || textFormatting.styles.includes(style),
  ),
)

/**
 * How a preview of this channel's text shows formatting: exactly as the
 * channel sends it, or for a flow on several channels only the styles every
 * formatting channel renders (the rest as typed).
 */
export const previewTextFormatting = (
  channel: string | null | undefined,
): PreviewTextFormatting => {
  const formatting = resolveTextFormatting(channel)
  return formatting.kind === "mixed"
    ? {
        styles: COMMON_TEXT_FORMAT_STYLES,
        removedStyles: [],
        nestsStyles: false,
      }
    : {
        styles: formatting.support?.styles ?? [],
        removedStyles: formatting.support?.removedStyles ?? [],
        nestsStyles: formatting.support?.nestsStyles ?? true,
      }
}
