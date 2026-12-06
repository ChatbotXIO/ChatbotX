"use client"

import { previewTextFormatting } from "@chatbotx.io/flow-config"
import { FormattedText } from "@/components/formatted-text"

type ChannelFormattedTextProps = {
  /** The node's channel; decides which formatting the preview shows. */
  channel?: string
  text: string
}

/**
 * A step viewer's message text as the node's channel sends it: a single
 * channel shows exactly what it renders and removes; a flow on several channels
 * shows the styles every formatting channel renders. Put it in a
 * `whitespace-pre-line` container to keep line breaks.
 */
export const ChannelFormattedText = ({
  channel,
  text,
}: ChannelFormattedTextProps) => (
  <FormattedText {...previewTextFormatting(channel)} text={text} />
)
