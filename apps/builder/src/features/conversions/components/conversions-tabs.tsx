"use client"

import { cn } from "@chatbotx.io/ui/lib/utils"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { useTranslations } from "next-intl"
import { conversionsBasePath } from "../lib/destination-path"

/**
 * The Conversions sections.
 * `conversions.title` is the brand label and reads the same in every language.
 */
export function ConversionsTabs({ workspaceId }: { workspaceId: string }) {
  const t = useTranslations()
  const pathname = usePathname()
  const base = conversionsBasePath(workspaceId)
  const tabs = [
    {
      href: base,
      label: t("conversions.tabs.overview"),
      active: pathname === base,
    },
    {
      href: `${base}/events`,
      label: t("conversions.tabs.events"),
      active: pathname.startsWith(`${base}/events`),
    },
    {
      href: `${base}/sources`,
      label: t("conversions.tabs.sources"),
      active: pathname.startsWith(`${base}/sources`),
    },
    {
      href: `${base}/destinations`,
      label: t("conversions.tabs.destinations"),
      active: pathname.startsWith(`${base}/destinations`),
    },
  ]

  return (
    <nav
      aria-label={t("conversions.title")}
      className="mb-4 flex items-center gap-1 overflow-x-auto rounded-xl border bg-card p-1"
    >
      {tabs.map((tab) => (
        <Link
          aria-current={tab.active ? "page" : undefined}
          className={cn(
            "whitespace-nowrap rounded-lg px-4 py-2 font-medium text-sm transition-colors hover:bg-muted",
            tab.active && "bg-primary/10 text-primary",
          )}
          href={tab.href}
          key={tab.href}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  )
}
