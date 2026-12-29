"use client"

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"

/** One line of text, cut with an ellipsis, with the full text in a tooltip. */
export function TruncatedText({ text }: { text: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="block truncate">{text}</span>} />
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  )
}
