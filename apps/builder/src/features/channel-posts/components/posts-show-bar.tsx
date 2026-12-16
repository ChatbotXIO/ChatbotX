"use client"

import { ClockIcon, TriangleAlertIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { CountedToggleGroup } from "@/features/social-posts/components/counted-toggle-group"
import { POSTS_SHOW_OPTIONS, type PostsShow } from "../lib/posts-show"

const SHOW_LABEL_KEYS = {
  awaiting: "posts.show.awaiting",
  channels: "posts.show.channels",
  drafts: "posts.calendar.list.filters.drafts",
  needsAttention: "posts.calendar.list.filters.needsAttention",
  published: "posts.calendar.list.filters.published",
  scheduled: "posts.calendar.list.filters.scheduled",
} as const satisfies Record<PostsShow, string>

/** The tabs that wait for the person: marked while the number shown is above zero. */
const SHOW_MARKS: Partial<Record<PostsShow, ReactNode>> = {
  awaiting: <ClockIcon aria-hidden className="size-3.5 text-amber-500" />,
  needsAttention: (
    <TriangleAlertIcon aria-hidden className="size-3.5 text-destructive" />
  ),
}

/**
 * The Posts tab's status tabs, always all of them, each with its count; an
 * empty one shows no number. On a phone the strip scrolls sideways.
 */
export const PostsShowBar = ({
  awaitingHasMore,
  counts,
  onChange,
  show,
}: {
  /** The waiting list has another page: its count reads "n+". */
  awaitingHasMore: boolean
  /** Items per tab; `channels` has none. */
  counts: Partial<Record<PostsShow, number>>
  onChange: (show: PostsShow) => void
  show: PostsShow
}) => {
  const t = useTranslations()
  const options = POSTS_SHOW_OPTIONS.map((value) => {
    const count = counts[value] || undefined
    return {
      count,
      hasMore: value === "awaiting" && awaitingHasMore,
      icon: count ? SHOW_MARKS[value] : null,
      label: t(SHOW_LABEL_KEYS[value]),
      value,
    }
  })
  return (
    <div className="max-sm:overflow-x-auto">
      <CountedToggleGroup
        className="max-sm:flex-nowrap"
        label={t("posts.show.label")}
        onChange={onChange}
        options={options}
        value={show}
      />
    </div>
  )
}
