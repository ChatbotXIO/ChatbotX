"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { useTranslations } from "next-intl"
import type { ComponentProps, ReactNode } from "react"

/**
 * A disabled button for a blocked workspace (trial or limit) that says why: a
 * disabled button takes no hover or focus, so its wrapper carries the tooltip.
 */
export const BlockedButton = ({
  children,
  variant,
}: {
  children: ReactNode
  variant?: ComponentProps<typeof Button>["variant"]
}) => {
  const t = useTranslations()
  return (
    <Tooltip>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a disabled button takes no focus, so its wrapper carries the tooltip */}
      <TooltipTrigger render={<span className="inline-flex" tabIndex={0} />}>
        <Button
          className="pointer-events-none"
          disabled
          size="sm"
          tabIndex={-1}
          variant={variant}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{t("posts.header.blocked")}</TooltipContent>
    </Tooltip>
  )
}
