"use client"

import { cn } from "@chatbotx.io/ui/lib/utils"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { useTranslations } from "next-intl"
import { keepTabInView } from "../lib/keep-tab-in-view"
import { postsSectionTabAt, postsSectionTabPath } from "./posts-section-shell"

/**
 * The Posts area's five sections: the posts (the list, the waiting list,
 * creating one), the calendar, planning (the content plan, recurring series), how
 * the posts performed, and settings.
 */
export const PostsTabs = ({ workspaceId }: { workspaceId: string }) => {
  const t = useTranslations()
  const pathname = usePathname()
  const base = `/space/${workspaceId}/posts`
  const analytics = `${base}/analytics`
  const calendar = `${base}/calendar`
  const sectionTab = postsSectionTabAt(pathname, base)
  const onAnalytics = pathname.startsWith(analytics)
  const onCalendar = pathname.startsWith(calendar)
  const tabs = [
    {
      active: !(onAnalytics || onCalendar || sectionTab),
      href: base,
      label: t("posts.tabs.posts"),
    },
    { active: onCalendar, href: calendar, label: t("posts.tabs.calendar") },
    {
      active: sectionTab === "planning",
      href: postsSectionTabPath("planning", base),
      label: t("posts.header.plan"),
    },
    { active: onAnalytics, href: analytics, label: t("posts.tabs.analytics") },
    {
      active: sectionTab === "settings",
      href: postsSectionTabPath("settings", base),
      label: t("posts.settings.label"),
    },
  ]

  return (
    <nav
      aria-label={t("posts.title")}
      className="mb-4 flex items-center gap-1 rounded-xl border bg-card p-1 max-sm:overflow-x-auto"
    >
      {tabs.map((tab) => (
        <Link
          aria-current={tab.active ? "page" : undefined}
          className={cn(
            "shrink-0 rounded-lg px-4 py-2 font-medium text-sm transition-colors hover:bg-muted",
            tab.active && "bg-primary/10 text-primary",
          )}
          href={tab.href}
          key={tab.href}
          ref={tab.active ? keepTabInView : undefined}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  )
}
