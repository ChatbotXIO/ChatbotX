"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { Loader2Icon, SearchIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useMemo, useState } from "react"
import type { z } from "zod"
import { formatPostTitle } from "@/features/channel-posts/lib/post-title"
import type { channelPostManagementCursor } from "@/features/channel-posts/schema/management"
import {
  type PickerPost,
  PostGrid,
} from "@/features/shared/comment-automation/post-picker"
import { useWorkspaceId } from "@/hooks/routing"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { orpc } from "@/lib/orpc/query"
import type { SourceDraft } from "../../lib/source-filters"
import { MAX_FILTER_POSTS } from "../../schema/query"
import {
  ChoiceGroup,
  SOURCE_SEARCH_DEBOUNCE_MS,
  SourceFooter,
  SourcePanel,
} from "./source-filter-parts"

const PAGE_SIZE = 30

type PostCursor = z.infer<typeof channelPostManagementCursor>

type LiveChoice = "live" | "ended"

const LIVE_CHOICES: readonly {
  value: LiveChoice
  labelKey: "posts.postType.liveNow" | "posts.postType.pastLive"
}[] = [
  { value: "live", labelKey: "posts.postType.liveNow" },
  { value: "ended", labelKey: "posts.postType.pastLive" },
]

type SourcePostsPanelProps = {
  draft: SourceDraft
  /** Whether a post filter is on right now, so an empty selection can clear it. */
  hasApplied: boolean
  /** Whether applying Comments mode turns off filters that only exist for messages (the Messages item, AI state, ads, web pages). */
  replacesMessageFilters: boolean
  /** Whether applying Messages from comments turns off the Comments filters. */
  replacesComments: boolean
  /** Whether applying turns off the Reviews filter. */
  replacesReviews: boolean
  onDraft: (patch: Partial<SourceDraft>) => void
  onApply: (side: "include" | "exclude") => void
}

/**
 * The Posts tab of the source filter: the workspace's posts with search, topic
 * and live filters, in one of two modes (the comment threads of the posts, or
 * the chats of customers who got a private reply from them). The selection is
 * a draft; only "Filter" or "Filter (exclude)" applies it, so the list does
 * not reload on every click.
 */
export function SourcePostsPanel({
  draft,
  hasApplied,
  onApply,
  onDraft,
  replacesComments,
  replacesReviews,
  replacesMessageFilters,
}: SourcePostsPanelProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const [search, setSearch] = useState("")
  const [topicIds, setTopicIds] = useState<string[]>([])
  const [live, setLive] = useState<LiveChoice | null>(null)
  const debouncedSearch = useDebouncedValue(
    search.trim(),
    SOURCE_SEARCH_DEBOUNCE_MS,
  )
  const isMessagesMode = draft.postMode === "privateReplyDm"

  const topics = useQuery(
    orpc.channelPostManagementAPIs.privateListPostTopicsAPI.queryOptions({
      input: { workspaceId },
    }),
  )
  const posts = useInfiniteQuery(
    orpc.channelPostManagementAPIs.privateListManagedChannelPostsAPI.infiniteOptions(
      {
        getNextPageParam: (page) => page.nextCursor ?? undefined,
        initialPageParam: undefined as PostCursor | undefined,
        input: (cursor: PostCursor | undefined) => ({
          cursor,
          limit: PAGE_SIZE,
          liveStatus: live ?? undefined,
          search: debouncedSearch || undefined,
          topicIds: topicIds.length > 0 ? topicIds : undefined,
          workspaceId,
        }),
      },
    ),
  )
  const isAtLimit = draft.postIds.length >= MAX_FILTER_POSTS
  const pickerPosts = useMemo(
    () =>
      (posts.data?.pages.flatMap((page) => page.items) ?? []).map(
        (post): PickerPost => ({
          id: post.id,
          message: formatPostTitle(post, t),
          full_picture: post.thumbnailUrl ?? undefined,
          created_time: (post.publishedAt ?? new Date(0)).toISOString(),
          // At the cap only a selected post can still be clicked, to unselect it.
          isDisabled: isAtLimit && !draft.postIds.includes(post.id),
        }),
      ),
    [posts.data, t, isAtLimit, draft.postIds],
  )

  const canApply = draft.postIds.length > 0
  const toggleTopic = (topicId: string) =>
    setTopicIds((current) =>
      current.includes(topicId)
        ? current.filter((id) => id !== topicId)
        : [...current, topicId],
    )
  const togglePost = (postId: string) =>
    onDraft({
      postIds: draft.postIds.includes(postId)
        ? draft.postIds.filter((id) => id !== postId)
        : [...draft.postIds, postId],
    })

  return (
    <SourcePanel
      footer={
        <SourceFooter
          canClear={canApply}
          notes={[
            ...(isAtLimit
              ? [t("inboxFilters.source.limit", { max: MAX_FILTER_POSTS })]
              : []),
            ...(isMessagesMode ? [t("inboxFilters.source.noExclude")] : []),
            ...(isMessagesMode && replacesComments
              ? [t("inboxFilters.source.replacesComments")]
              : []),
            ...(!isMessagesMode && replacesMessageFilters
              ? [t("inboxFilters.source.replacesMessages")]
              : []),
            ...(replacesReviews
              ? [t("inboxFilters.source.replacesReviews")]
              : []),
          ]}
          onClear={() => onDraft({ postIds: [] })}
          summary={t("inboxFilters.source.selected", {
            count: draft.postIds.length,
          })}
        >
          <Button
            disabled={!canApply || isMessagesMode}
            onClick={() => onApply("exclude")}
            type="button"
            variant="outline"
          >
            {t("inboxFilters.source.applyExclude")}
          </Button>
          <Button
            disabled={!(canApply || hasApplied)}
            onClick={() => onApply("include")}
            type="button"
          >
            {t("actions.filter")}
          </Button>
        </SourceFooter>
      }
    >
      <ChoiceGroup
        label={t("inboxFilters.source.postMode.label")}
        onChange={(postMode) => onDraft({ postMode })}
        options={[
          {
            value: "commentThread",
            label: t("inboxFilters.rail.comments"),
          },
          {
            value: "privateReplyDm",
            label: t("inboxFilters.source.postMode.privateReplyDm"),
          },
        ]}
        value={draft.postMode}
      />
      <p className="text-muted-foreground text-xs">
        {t(
          isMessagesMode
            ? "inboxFilters.source.privateReplyHint"
            : "inboxFilters.source.commentsHint",
        )}
      </p>
      <div className="relative">
        <SearchIcon
          aria-hidden
          className="absolute start-2.5 top-2.5 size-4 text-muted-foreground"
        />
        <Input
          aria-label={t("inboxFilters.source.search")}
          className="ps-8"
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t("inboxFilters.source.search")}
          value={search}
        />
      </div>
      <div className="flex flex-wrap gap-1.5">
        {LIVE_CHOICES.map((choice) => (
          <Button
            aria-pressed={live === choice.value}
            key={choice.value}
            onClick={() => setLive(live === choice.value ? null : choice.value)}
            size="sm"
            type="button"
            variant={live === choice.value ? "default" : "outline"}
          >
            {t(choice.labelKey)}
          </Button>
        ))}
        {(topics.data?.items ?? []).map((topic) => (
          <Button
            aria-pressed={topicIds.includes(topic.id)}
            key={topic.id}
            onClick={() => toggleTopic(topic.id)}
            size="sm"
            type="button"
            variant={topicIds.includes(topic.id) ? "default" : "outline"}
          >
            {topic.name}
          </Button>
        ))}
      </div>
      <div className="max-h-72 min-h-28 shrink-0 overflow-y-auto">
        {posts.isError ? (
          <div
            className="flex flex-col items-center gap-2 py-8 text-center"
            role="alert"
          >
            <p className="text-destructive text-sm">
              {t("inboxFilters.source.loadError")}
            </p>
            <Button
              onClick={() => posts.refetch()}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("actions.retry")}
            </Button>
          </div>
        ) : (
          <PostGrid
            emptyText={t("inboxFilters.source.noPosts")}
            loading={posts.isPending}
            onToggle={togglePost}
            posts={pickerPosts}
            selectedIds={draft.postIds}
          />
        )}
        {posts.hasNextPage && (
          <Button
            className="mt-2 w-full"
            disabled={posts.isFetchingNextPage}
            onClick={() => posts.fetchNextPage()}
            type="button"
            variant="outline"
          >
            {posts.isFetchingNextPage && (
              <Loader2Icon aria-hidden className="size-4 animate-spin" />
            )}
            {t("actions.loadMore")}
          </Button>
        )}
      </div>
    </SourcePanel>
  )
}
