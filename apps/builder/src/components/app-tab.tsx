"use client"

import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { cn } from "@chatbotx.io/ui/lib/utils"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { useState } from "react"
import { LinkPendingReporter } from "@/components/navigation-pending"
import { TabContentSkeleton } from "@/components/workspace-skeletons"

type AppTabProps = {
  tabs: {
    label: string
    href: string
    isActive: boolean
    disabled?: boolean
    disabledPresentation?: "muted" | "normal"
    disabledTooltip?: string
  }[]
}

// In a flat section the strip is an underline bar of rows as tall as the
// section menu's.
// The arbitrary variant, not `in-data-*`: it adds specificity, which these need
// to win over the framed `md:py-6`.
export const FLAT_TAB_CLASS =
  "[[data-card-surface=flat]_&]:flex [[data-card-surface=flat]_&]:h-9 [[data-card-surface=flat]_&]:items-center [[data-card-surface=flat]_&]:py-0"

function getTabClassName(tab: AppTabProps["tabs"][number]) {
  // `shrink-0` + `whitespace-nowrap` keep each tab at its natural width so
  // the strip overflows (and scrolls) instead of squeezing labels.
  const base = cn(
    "shrink-0 whitespace-nowrap border-b-2 py-4 text-sm md:py-6",
    FLAT_TAB_CLASS,
  )
  if (tab.disabled) {
    const disabledPresentation =
      tab.disabledPresentation === "normal"
        ? "text-gray-800 dark:text-gray-400"
        : "text-gray-400 opacity-60 dark:text-gray-500"
    return `${base} cursor-not-allowed border-transparent font-medium ${disabledPresentation}`
  }
  if (tab.isActive) {
    return `${base} border-neutral-700 dark:border-white dark:text-gray-50`
  }
  return `${base} border-transparent font-medium text-gray-800 dark:text-gray-400`
}

export function AppTab({ tabs }: AppTabProps) {
  const pathname = usePathname()
  // Tracked here rather than in the workspace-wide boundary so a tab switch
  // keeps this strip on screen and only swaps the content below it.
  const [pendingHref, setPendingHref] = useState<string | null>(null)

  return (
    <>
      {/* `data-local-navigation-pending`: this strip shows its own pending UI, so the workspace-wide skeleton ignores its links. */}
      <Card
        className="in-data-[card-surface=flat]:border-b py-0"
        data-local-navigation-pending=""
        pageFrame
      >
        {/*
        Several surfaces render 5-6 tabs, which cannot fit a phone. Scrolling
        the strip keeps every tab reachable without pushing the page itself
        into horizontal overflow. The scrollbar is hidden because the strip
        sits directly under a card edge, where a persistent bar reads as a
        rendering artefact; touch scrolling needs no visible track.
      */}
        {/* Flat, the active underline sits on the strip's own border. */}
        <CardContent className="scrollbar-hide in-data-[card-surface=flat]:-mb-px flex flex-nowrap items-center gap-4 overflow-x-auto px-4 md:gap-8 md:px-8">
          {tabs.map((tab) =>
            tab.disabled ? (
              <Tooltip key={tab.href}>
                <TooltipTrigger
                  render={
                    <span
                      aria-disabled="true"
                      className={getTabClassName(tab)}
                      title={tab.disabledTooltip}
                    >
                      {tab.label}
                    </span>
                  }
                />
                {tab.disabledTooltip ? (
                  <TooltipContent>{tab.disabledTooltip}</TooltipContent>
                ) : null}
              </Tooltip>
            ) : (
              <Link
                className={getTabClassName(tab)}
                href={tab.href}
                key={tab.href}
              >
                {tab.label}
                {/*
                  Re-clicking the open tab on its own page keeps the URL, so it
                  needs no pending UI; from a nested page it navigates.
                */}
                {!(tab.isActive && tab.href.split("?")[0] === pathname) && (
                  <LinkPendingReporter
                    href={tab.href}
                    setPendingHref={setPendingHref}
                  />
                )}
              </Link>
            ),
          )}
        </CardContent>
      </Card>
      {pendingHref && <TabContentSkeleton />}
    </>
  )
}
