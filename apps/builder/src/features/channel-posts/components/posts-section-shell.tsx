"use client"

import { cn } from "@chatbotx.io/ui/lib/utils"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { keepTabInView } from "../lib/keep-tab-in-view"

type Section = {
  /** Message key of the menu entry. */
  label: string
  /** URL segments under `/posts` the entry stands for; the first is where it links. */
  segments: readonly string[]
}

/**
 * The Posts tabs that hold several pages: each lists its pages, in menu
 * order, and opens the first. `accounts` is the old URL of `connect`.
 */
const POSTS_SECTION_TABS = {
  planning: {
    label: "posts.header.plan",
    sections: [
      { label: "socialPostsAi.plan.entry", segments: ["plan"] },
      { label: "socialPostsAi.series.entry", segments: ["ai-series"] },
    ],
  },
  settings: {
    label: "posts.settings.label",
    sections: [
      { label: "posts.settings.connected", segments: ["connect", "accounts"] },
      { label: "socialPostsAi.pageProfile.entry", segments: ["ai-profile"] },
      { label: "posts.settings.aiInUse", segments: ["ai-in-use"] },
      { label: "posts.settings.feeds", segments: ["feeds"] },
    ],
  },
} as const satisfies Record<
  string,
  { label: string; sections: readonly Section[] }
>
type PostsSectionTab = keyof typeof POSTS_SECTION_TABS

const TABS = Object.keys(POSTS_SECTION_TABS) as PostsSectionTab[]

/** Where a tab links: its first page. */
export const postsSectionTabPath = (tab: PostsSectionTab, base: string) =>
  `${base}/${POSTS_SECTION_TABS[tab].sections[0].segments[0]}`

const sectionAt = (
  pathname: string,
  base: string,
): { section: Section; tab: PostsSectionTab } | undefined => {
  for (const tab of TABS) {
    const section = POSTS_SECTION_TABS[tab].sections.find((candidate) =>
      candidate.segments.some((segment) =>
        pathname.startsWith(`${base}/${segment}`),
      ),
    )
    if (section) {
      return { section, tab }
    }
  }
  return
}

/** The section tab a path belongs to, if any. */
export const postsSectionTabAt = (
  pathname: string,
  base: string,
): PostsSectionTab | undefined => sectionAt(pathname, base)?.tab

/**
 * A page of a section tab (Planning, Settings) inside its frame: the tab's
 * pages as a menu on the left (a sideways strip on a phone), the page on the
 * right. Any other Posts page passes through unchanged.
 */
export const PostsSectionShell = ({
  children,
  workspaceId,
}: {
  children: ReactNode
  workspaceId: string
}) => {
  const t = useTranslations()
  const pathname = usePathname()
  const base = `/space/${workspaceId}/posts`
  const current = sectionAt(pathname, base)
  if (!current) {
    return children
  }
  const tab = POSTS_SECTION_TABS[current.tab]

  return (
    <div className="grid gap-6 md:grid-cols-[14rem_minmax(0,1fr)]">
      <nav
        aria-label={t(tab.label)}
        className="flex gap-1 max-md:overflow-x-auto md:flex-col"
      >
        {tab.sections.map((section: Section) => {
          const active = section === current.section
          return (
            <Link
              aria-current={active ? "page" : undefined}
              className={cn(
                "shrink-0 rounded-lg px-3 py-2 font-medium text-muted-foreground text-sm transition-colors hover:bg-muted hover:text-foreground",
                active &&
                  "bg-primary/10 text-primary hover:bg-primary/10 hover:text-primary",
              )}
              href={`${base}/${section.segments[0]}`}
              key={section.label}
              ref={active ? keepTabInView : undefined}
            >
              {t(section.label)}
            </Link>
          )
        })}
      </nav>
      <div className="min-w-0">{children}</div>
    </div>
  )
}
