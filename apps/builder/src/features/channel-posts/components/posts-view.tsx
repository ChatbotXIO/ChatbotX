"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { isPostManagementChannel } from "@chatbotx.io/utils/channel"
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useQueryStates } from "nuqs"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import type { z } from "zod"
import { useInboxAvatars } from "@/features/inboxes/hooks/use-inbox-avatars"
import { useInboxListState } from "@/features/inboxes/provider/inbox-hook"
import { ComposedPostsTable } from "@/features/social-posts/components/composed-posts-table"
import { usePostCounts } from "@/features/social-posts/hooks/use-calendar-posts"
import { usePublishDestinations } from "@/features/social-posts/hooks/use-publish-destinations"
import { flattenDestinations } from "@/features/social-posts/lib/publish-destination-options"
import { AwaitingApprovalBanner } from "@/features/social-posts-ai/components/awaiting-approval-banner"
import { PendingApprovalList } from "@/features/social-posts-ai/components/pending-approval-list"
import { useAwaitingTotal } from "@/features/social-posts-ai/hooks/use-approval"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { orpc } from "@/lib/orpc/query"
import { useChannelCommentExport } from "../hooks/use-channel-comment-export"
import { useExportFilteredComments } from "../hooks/use-export-filtered-comments"
import { useRefreshVisiblePostMetrics } from "../hooks/use-refresh-visible-post-metrics"
import { useRefreshWhenSyncSettles } from "../hooks/use-refresh-when-sync-settles"
import { channelsReportLive } from "../lib/post-capability"
import {
  listInputFromFilters,
  type PostsExportKind,
} from "../lib/posts-list-input"
import {
  effectivePostType,
  postListWaitsForInboxes,
  postsSearchParsers,
} from "../lib/posts-search-params"
import {
  bucketOfShow,
  composedNarrowingOf,
  DEFAULT_SHOW,
  type PostsShow,
} from "../lib/posts-show"
import { failedConnectedSyncs } from "../lib/sync-failures"
import { syncRefetchInterval } from "../lib/sync-polling"
import type { channelPostManagementCursor } from "../schema/management"
import { MergePostsDialog } from "./merge-posts-dialog"
import { PostCommentsDialog } from "./post-comments-dialog"
import { PostDetailSheet } from "./post-detail-sheet"
import { PostDownloadDialog } from "./post-download-dialog"
import { PostFilters } from "./post-filters"
import {
  type ManagedPost,
  POST_GRID,
  POST_TABLE_MIN_WIDTH,
  PostRow,
} from "./post-row"
import { PostsHeader } from "./posts-header"
import { PostsShowBar } from "./posts-show-bar"
import { PostsToolbar } from "./posts-toolbar"
import {
  NeedsAttentionAlert,
  PostsEmptyState,
  PostsStartCard,
  resolveStartState,
} from "./posts-view-states"
import { SyncFailureNotice } from "./sync-failure-notice"

type PostsCursor = z.infer<typeof channelPostManagementCursor>

const SEARCH_DEBOUNCE_MS = 400
const SKELETON_ROWS = 5

export const PostsView = ({
  canViewPhones,
  readOnly,
  workspaceId,
}: {
  /** The member may see contact phones (permission `canViewContactEmailAndPhone`). */
  canViewPhones: boolean
  /** The workspace is blocked (trial or limit): everything is read-only. */
  readOnly: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const [filters, setFilters] = useQueryStates(postsSearchParsers, {
    clearOnDefault: true,
  })
  const [searchText, setSearchText] = useState(filters.search ?? "")
  const [openedPosts, setOpenedPosts] = useState<ManagedPost[]>([])
  const [mergeOpen, setMergeOpen] = useState(false)
  const [detailPostId, setDetailPostId] = useState<string | null>(null)
  // The download dialog lives here, not in a menu, which unmounts when it closes.
  const [downloadRequest, setDownloadRequest] = useState<{
    kind: PostsExportKind
    post: ManagedPost
  } | null>(null)
  // One follower for the whole page: a row, the detail sheet and a page change
  // never start, stop or duplicate it.
  const channelExport = useChannelCommentExport(workspaceId)

  const debouncedSearch = useDebouncedValue(
    searchText.trim() || null,
    SEARCH_DEBOUNCE_MS,
  )
  useEffect(() => {
    if (debouncedSearch !== filters.search) {
      setFilters({ search: debouncedSearch })
    }
  }, [debouncedSearch, filters.search, setFilters])

  const inboxState = useInboxListState()
  const eligibleInboxes = inboxState.inboxes.filter((inbox) =>
    isPostManagementChannel(inbox.channel),
  )
  // An old URL may ask for live posts while no channel reports live: use "all".
  const listFilters = {
    ...filters,
    postType: effectivePostType(
      filters.postType,
      channelsReportLive(eligibleInboxes.map((inbox) => inbox.channel)),
    ),
  }
  const waitsForInboxes = postListWaitsForInboxes(
    inboxState.status,
    filters.postType,
  )
  const composedNarrowing = composedNarrowingOf(filters)
  const counts = usePostCounts(
    workspaceId,
    { destinationId: null, provider: null },
    true,
    {
      inboxIds: composedNarrowing.inboxIds,
      providers: composedNarrowing.providers,
    },
  )
  const awaiting = useAwaitingTotal(workspaceId)
  const destinations = usePublishDestinations(workspaceId)
  const countsReady = !(counts.isPending || awaiting.isPending)
  const composedCounts = counts.data
  const composedAllZero =
    countsReady &&
    awaiting.count === 0 &&
    !(
      composedCounts &&
      [
        composedCounts.drafts,
        composedCounts.needsAttention,
        composedCounts.published,
        composedCounts.scheduled,
      ].some((count) => count > 0)
    )
  const narrowed = Object.values(composedNarrowing).some(
    (value) => value !== undefined,
  )
  // No tab chosen and nothing composed: look at the channel's own posts too,
  // to tell an empty workspace from one that only has posts on its pages.
  const probesChannels = filters.show === null && composedAllZero && !narrowed

  const channelPostsOptions =
    orpc.channelPostManagementAPIs.privateListManagedChannelPostsAPI.infiniteOptions(
      {
        getNextPageParam: (page) => page.nextCursor ?? undefined,
        initialPageParam: undefined as PostsCursor | undefined,
        input: (cursor: PostsCursor | undefined) => ({
          ...listInputFromFilters(listFilters, cursor),
          workspaceId,
        }),
      },
    )
  const posts = useInfiniteQuery({
    ...channelPostsOptions,
    enabled:
      (filters.show === "channels" || probesChannels) && !waitsForInboxes,
  })

  const syncStatus = useQuery(
    orpc.channelPostManagementAPIs.privateGetChannelPostSyncStatusAPI.queryOptions(
      {
        input: { workspaceId },
        refetchInterval: (query) =>
          syncRefetchInterval(query.state.data?.items),
      },
    ),
  )
  useRefreshWhenSyncSettles(syncStatus.data?.items)
  const sync = useMutation(
    orpc.channelPostManagementAPIs.privateStartChannelPostSyncAPI.mutationOptions(
      {
        onError: (error) => toast.error(error.message),
        onSuccess: async (result) => {
          toast.success(
            result.items.some((item) => item.requested)
              ? t("posts.sync.started")
              : t("posts.sync.alreadyRunning"),
          )
          await Promise.all([
            queryClient.invalidateQueries({
              queryKey:
                orpc.channelPostManagementAPIs.privateListManagedChannelPostsAPI.key(),
            }),
            queryClient.invalidateQueries({
              queryKey:
                orpc.channelPostManagementAPIs.privateGetChannelPostSyncStatusAPI.key(),
            }),
          ])
        },
      },
    ),
  )

  const rows = posts.data?.pages.flatMap((page) => page.items) ?? []
  const pageAvatars = useInboxAvatars(
    workspaceId,
    rows.map((post) => post.inboxId),
  )
  const detailPost = rows.find((post) => post.id === detailPostId) ?? null
  // No tab chosen: the post list, once the counts tell an empty workspace apart.
  const show: PostsShow | null =
    filters.show ?? (countsReady ? DEFAULT_SHOW : null)
  const showsChannels = show === "channels"
  const composedBucket = show ? bucketOfShow(show) : undefined
  useRefreshVisiblePostMetrics({
    enabled: showsChannels && !readOnly,
    visibleIds: rows.map((post) => post.id),
    workspaceId,
  })
  // The sync also reads posts of channels the Posts menu does not list (Zalo
  // OA articles, read only for sending): their syncs are not shown here.
  const managedSyncItems = (syncStatus.data?.items ?? []).filter((item) =>
    isPostManagementChannel(item.channel),
  )
  const failedSyncs = failedConnectedSyncs(managedSyncItems, inboxState.inboxes)
  const hasChannel = eligibleInboxes.length > 0
  const noChannel = inboxState.status === "success" && !hasChannel
  const neverSynced =
    hasChannel &&
    syncStatus.isSuccess &&
    !managedSyncItems.some((item) => item.lastSyncedAt)
  const pagesReady = !destinations.isPending && inboxState.status !== "pending"
  const hasPage =
    hasChannel || flattenDestinations(destinations.data?.items ?? []).length > 0
  const startState = resolveStartState({
    countsReady,
    hasError: Boolean((counts.isError && !counts.data) || awaiting.isError),
    hasPage,
    pagesReady,
    probesChannels,
    rowsCount: rows.length,
    showChosen: filters.show !== null,
    channelPostsPending: posts.isPending,
  })
  // The tab is decided once: written to the URL (no history entry) so a later
  // count change, a realtime refetch included, never moves a reader away.
  useEffect(() => {
    if (filters.show === null && show && !startState) {
      setFilters({ show }, { history: "replace" })
    }
  }, [filters.show, show, startState, setFilters])

  const exportComments = useExportFilteredComments({
    filters: listFilters,
    workspaceId,
  })
  const exportDisabled =
    readOnly || exportComments.isExporting || noChannel || !showsChannels
  const exportTitle = readOnly
    ? t("posts.export.blocked")
    : t("posts.export.menu")

  const tabCounts: Partial<Record<PostsShow, number>> = {
    awaiting: awaiting.count,
    drafts: composedCounts?.drafts,
    needsAttention: composedCounts?.needsAttention,
    published: composedCounts?.published,
    scheduled: composedCounts?.scheduled,
  }
  const failedPosts = composedCounts?.needsAttention ?? 0

  return (
    <div className="space-y-4">
      <PostsHeader
        readOnly={readOnly}
        title={t("posts.title")}
        workspaceId={workspaceId}
      />
      {startState === "loading" || (show === null && startState !== "error") ? (
        <div aria-busy className="space-y-3">
          <Skeleton className="h-9 w-72 max-w-full" />
          <Skeleton className="h-64 w-full rounded-2xl" />
        </div>
      ) : null}
      {startState === "error" ? (
        <p className="flex flex-wrap items-center gap-2 text-destructive text-sm">
          {t("messages.errorLoadingData")}
          <Button
            onClick={() => {
              counts.refetch()
              awaiting.refetch()
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("actions.retry")}
          </Button>
        </p>
      ) : null}
      {startState === "noPage" || startState === "noPosts" ? (
        <PostsStartCard
          kind={startState}
          readOnly={readOnly}
          workspaceId={workspaceId}
        />
      ) : null}
      {show && !startState ? (
        <>
          {show === "awaiting" ? null : (
            <AwaitingApprovalBanner
              awaiting={awaiting}
              workspaceId={workspaceId}
            />
          )}
          {show !== "needsAttention" && failedPosts > 0 ? (
            <NeedsAttentionAlert
              count={failedPosts}
              workspaceId={workspaceId}
            />
          ) : null}
          <PostsShowBar
            awaitingHasMore={awaiting.hasMore}
            counts={tabCounts}
            onChange={(next) => setFilters({ show: next })}
            show={show}
          />
          {show === "awaiting" ? (
            <PendingApprovalList
              readOnly={readOnly}
              workspaceId={workspaceId}
            />
          ) : (
            <>
              <PostsToolbar
                exportComments={exportComments}
                exportDisabled={exportDisabled}
                exportTitle={exportTitle}
                from={filters.from}
                isSyncing={sync.isPending}
                noChannel={noChannel}
                onFromChange={(value) => setFilters({ from: value })}
                onOpenMerge={() => setMergeOpen(true)}
                onSearchTextChange={setSearchText}
                onSync={() => sync.mutate({ workspaceId })}
                onToChange={(value) => setFilters({ to: value })}
                readOnly={readOnly}
                searchText={searchText}
                to={filters.to}
              />

              {composedBucket ? null : (
                <SyncFailureNotice
                  failures={failedSyncs}
                  isRetrying={sync.isPending || readOnly}
                  onRetry={(inboxId) =>
                    sync.mutate({ inboxIds: [inboxId], workspaceId })
                  }
                  workspaceId={workspaceId}
                />
              )}

              <div className="flex flex-col gap-4 xl:flex-row">
                <PostFilters
                  scope={composedBucket ? "composed" : "channels"}
                  workspaceId={workspaceId}
                />
                <section className="relative min-w-0 max-w-full flex-1 self-start overflow-x-auto rounded-2xl border bg-card">
                  {composedBucket ? (
                    <ComposedPostsTable
                      bucket={composedBucket}
                      narrowing={composedNarrowing}
                      readOnly={readOnly}
                      workspaceId={workspaceId}
                    />
                  ) : (
                    <>
                      <div className={POST_TABLE_MIN_WIDTH}>
                        <div>
                          <div
                            className={cn(
                              POST_GRID,
                              "hidden border-b px-5 py-5 font-semibold text-sm md:grid",
                            )}
                          >
                            <span>{t("posts.columns.content")}</span>
                            <span className="border-s ps-4">
                              {t("posts.columns.topic")}
                            </span>
                            <span className="border-s ps-4">
                              {t("posts.columns.author")}
                            </span>
                            <span className="border-s ps-4">
                              {t("actions.actions")}
                            </span>
                          </div>
                          {posts.isPending
                            ? Array.from(
                                { length: SKELETON_ROWS },
                                (_, index) => (
                                  <div
                                    className={cn(
                                      POST_GRID,
                                      "border-b px-5 py-4",
                                    )}
                                    key={`skeleton-${index.toString()}`}
                                  >
                                    <div className="flex gap-3">
                                      <Skeleton className="size-16 rounded-lg" />
                                      <div className="space-y-2">
                                        <Skeleton className="h-4 w-64 max-w-full" />
                                        <Skeleton className="h-3 w-40" />
                                      </div>
                                    </div>
                                    <Skeleton className="mx-auto hidden h-6 w-20 md:block" />
                                    <Skeleton className="hidden h-9 w-28 md:ms-4 md:block" />
                                    <Skeleton className="mx-auto hidden size-8 rounded-md md:block" />
                                  </div>
                                ),
                              )
                            : rows.map((post) => (
                                <PostRow
                                  canViewPhones={canViewPhones}
                                  key={post.id}
                                  onOpenComments={(opened) =>
                                    setOpenedPosts([opened])
                                  }
                                  onOpenDetail={(opened) =>
                                    setDetailPostId(opened.id)
                                  }
                                  onOpenDownload={(opened, kind) =>
                                    setDownloadRequest({ kind, post: opened })
                                  }
                                  pageAvatar={
                                    pageAvatars.get(post.inboxId)?.avatar ??
                                    null
                                  }
                                  post={post}
                                  readOnly={readOnly}
                                  workspaceId={workspaceId}
                                />
                              ))}
                        </div>
                      </div>
                      {posts.isError ? (
                        <div className="flex items-center justify-center gap-2 p-6 text-destructive text-sm">
                          {t("messages.errorLoadingData")}
                          <Button
                            onClick={() => posts.refetch()}
                            size="sm"
                            variant="ghost"
                          >
                            {t("actions.retry")}
                          </Button>
                        </div>
                      ) : null}
                      {posts.isSuccess && rows.length === 0 ? (
                        <PostsEmptyState
                          neverSynced={neverSynced}
                          noChannel={noChannel}
                          onLoadPosts={() => sync.mutate({ workspaceId })}
                          readOnly={readOnly || sync.isPending}
                          workspaceId={workspaceId}
                        />
                      ) : null}
                      {posts.hasNextPage ? (
                        <div className="flex justify-center border-t p-4">
                          <Button
                            disabled={posts.isFetchingNextPage}
                            onClick={() => posts.fetchNextPage()}
                            variant="outline"
                          >
                            {posts.isFetchingNextPage ? (
                              <Loader2Icon className="animate-spin" />
                            ) : null}
                            {t("posts.loadMore")}
                          </Button>
                        </div>
                      ) : null}
                    </>
                  )}
                </section>
              </div>
            </>
          )}
        </>
      ) : null}
      <MergePostsDialog
        onMerge={(merged) => {
          setMergeOpen(false)
          setOpenedPosts(merged)
        }}
        onOpenChange={setMergeOpen}
        open={mergeOpen}
        workspaceId={workspaceId}
      />
      {downloadRequest ? (
        <PostDownloadDialog
          canViewContactData={canViewPhones}
          channelExport={channelExport}
          kind={downloadRequest.kind}
          onOpenChange={(open) => {
            if (!open) {
              setDownloadRequest(null)
            }
          }}
          open
          post={downloadRequest.post}
          readOnly={readOnly}
          workspaceId={workspaceId}
        />
      ) : null}
      <PostDetailSheet
        canViewPhones={canViewPhones}
        onOpenChange={(open) => {
          if (!open) {
            setDetailPostId(null)
          }
        }}
        onOpenComments={(opened) => setOpenedPosts([opened])}
        onOpenDownload={(opened, kind) =>
          setDownloadRequest({ kind, post: opened })
        }
        post={detailPost}
        readOnly={readOnly}
        workspaceId={workspaceId}
      />
      <PostCommentsDialog
        canViewPhones={canViewPhones}
        onOpenChange={(open) => {
          if (!open) {
            setOpenedPosts([])
          }
        }}
        posts={openedPosts}
        readOnly={readOnly}
        workspaceId={workspaceId}
      />
    </div>
  )
}
