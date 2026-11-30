"use client"

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import type { ReactNode } from "react"

type AdminOnlyProps = {
  isDisabled: boolean
  tooltip: string
  children: ReactNode
}

/**
 * The disabled-control pattern used by `CallActionButton`: a disabled control
 * fires no pointer events, so the tooltip trigger is a wrapping span.
 */
export const AdminOnly = ({
  isDisabled,
  tooltip,
  children,
}: AdminOnlyProps) => {
  if (!isDisabled) {
    return children
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span className="inline-flex w-full">{children}</span>}
      />
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  )
}
