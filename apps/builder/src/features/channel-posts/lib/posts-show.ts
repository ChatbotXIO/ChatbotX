import type { SocialPostMediaFilter } from "@chatbotx.io/database/partials"
import type { PostManagementChannel } from "@chatbotx.io/utils/channel"
import type { SocialProvider } from "@chatbotx.io/utils/social-account"
import type { SocialPostBucket } from "@chatbotx.io/utils/social-post"
import { PROVIDER_BY_POST_CHANNEL } from "./post-provider"
import type { PostTypeFilter } from "./posts-search-params"

/**
 * What the Posts tab shows, left to right: the post list read from the
 * channels (the synced table), the AI posts waiting for approval, or one
 * bucket of composed posts.
 */
export const POSTS_SHOW_OPTIONS = [
  "channels",
  "awaiting",
  "needsAttention",
  "drafts",
  "scheduled",
  "published",
] as const satisfies readonly (SocialPostBucket | "awaiting" | "channels")[]
export type PostsShow = (typeof POSTS_SHOW_OPTIONS)[number]

/** The composed-post bucket a choice lists, or `undefined` for the waiting list and the channel table. */
export const bucketOfShow = (show: PostsShow): SocialPostBucket | undefined =>
  show === "channels" || show === "awaiting" ? undefined : show

/** The tab that opens when the URL names none: the post list, the first tab. */
export const DEFAULT_SHOW = POSTS_SHOW_OPTIONS[0]

/** The post types a composed post can have; a live filter means nothing there. */
export const COMPOSED_POST_TYPES = {
  photo: "image",
  post: "none",
  video: "video",
} as const satisfies Partial<Record<PostTypeFilter, string>>

export const isComposedPostType = (
  type: PostTypeFilter,
): type is keyof typeof COMPOSED_POST_TYPES =>
  Object.hasOwn(COMPOSED_POST_TYPES, type)

/** What the Posts tab's shared filters narrow a composed-post list by. */
export type ComposedNarrowing = {
  createdByIds?: string[]
  from?: Date
  inboxIds?: string[]
  mediaKinds?: SocialPostMediaFilter[]
  providers?: SocialProvider[]
  search?: string
  to?: Date
  topicIds?: string[]
}

const startOfDay = (value: string | null): Date | undefined =>
  value ? new Date(`${value}T00:00:00`) : undefined
const endOfDay = (value: string | null): Date | undefined =>
  value ? new Date(`${value}T23:59:59.999`) : undefined

/**
 * The shared filters (channel, page / account, type, topic, search, date range)
 * and the composed posts' own (creator) as the
 * composed-post list's own: channels become networks, pages become inboxes,
 * the dates keep posts with a destination scheduled or published in the range.
 */
export const composedNarrowingOf = (filters: {
  channels: readonly PostManagementChannel[]
  creatorIds: readonly string[]
  from: string | null
  inboxIds: readonly string[]
  postType: PostTypeFilter | null
  search: string | null
  to: string | null
  topicIds: readonly string[]
}): ComposedNarrowing => ({
  createdByIds: filters.creatorIds.length ? [...filters.creatorIds] : undefined,
  from: startOfDay(filters.from),
  inboxIds: filters.inboxIds.length ? [...filters.inboxIds] : undefined,
  mediaKinds:
    filters.postType && isComposedPostType(filters.postType)
      ? [COMPOSED_POST_TYPES[filters.postType]]
      : undefined,
  providers: filters.channels.length
    ? filters.channels.map((channel) => PROVIDER_BY_POST_CHANNEL[channel])
    : undefined,
  search: filters.search ?? undefined,
  to: endOfDay(filters.to),
  topicIds: filters.topicIds.length ? [...filters.topicIds] : undefined,
})
