"use client"

import { useTranslations } from "next-intl"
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

/** Always offered, even when empty: where finished posts and the channel's own posts live. */
const ALWAYS_SHOWN: readonly PostsShow[] = ["channels", "published"]

/**
 * The Posts tab's status tabs, each with its count. A tab with nothing in it
 * is hidden, except the post list, Published and the tab that is open. On a
 * phone the strip scrolls sideways.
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
  const options = POSTS_SHOW_OPTIONS.filter(
    (value) =>
      value === show ||
      ALWAYS_SHOWN.includes(value) ||
      (counts[value] ?? 0) > 0,
  ).map((value) => ({
    count: counts[value],
    hasMore: value === "awaiting" && awaitingHasMore,
    label: t(SHOW_LABEL_KEYS[value]),
    value,
  }))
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
