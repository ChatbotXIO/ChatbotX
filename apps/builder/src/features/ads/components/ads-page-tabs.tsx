"use client"

import { cn } from "@chatbotx.io/ui/lib/utils"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { ADS_CAMPAIGNS_TAB } from "../lib/ads-menu"

const TABS = [
  { path: ADS_CAMPAIGNS_TAB.tabOf, labelKey: "ads.nav.adPerformance" },
  { path: ADS_CAMPAIGNS_TAB.path, labelKey: "ads.nav.campaigns" },
] as const

/**
 * The tabs of the Ads page: our numbers per ad, and the campaigns tree. Plain
 * links to two pages one rule shows together, so a tab never leads to a 404.
 */
export function AdsPageTabs({
  active,
  workspaceId,
}: {
  active: (typeof TABS)[number]["path"]
  workspaceId: string
}) {
  const t = useTranslations()
  return (
    <nav
      aria-label={t("ads.campaigns.tabsLabel")}
      className="flex max-w-full gap-1 overflow-x-auto border-b"
    >
      {TABS.map((tab) => (
        <Link
          aria-current={tab.path === active ? "page" : undefined}
          className={cn(
            "-mb-px whitespace-nowrap rounded-t-md border-transparent border-b-2 px-3 py-2 font-medium text-muted-foreground text-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
            tab.path === active && "border-foreground text-foreground",
          )}
          href={`/space/${workspaceId}/ads/${tab.path}`}
          key={tab.path}
        >
          {t(tab.labelKey)}
        </Link>
      ))}
    </nav>
  )
}
