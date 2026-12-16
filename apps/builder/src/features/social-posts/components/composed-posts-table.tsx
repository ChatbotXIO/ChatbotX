"use client"

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import type { SocialPostBucket } from "@chatbotx.io/utils/social-post"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { ImageIcon, Loader2Icon, PlayIcon } from "lucide-react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import type { ComposedNarrowing } from "@/features/channel-posts/lib/posts-show"
import { ProviderAvatar } from "@/features/social-accounts/components/provider-avatar"
import { orpc } from "@/lib/orpc/query"
import { useComposedPosts } from "../hooks/use-calendar-posts"
import { useDuplicatePost } from "../hooks/use-duplicate-post"
import { useStatusLabel } from "../hooks/use-status-label"
import { STATUS_TONES } from "../lib/calendar-tones"
import {
  type ComposedPostBadge,
  type ComposedPrimaryAction,
  composedPostBadge,
  composedPostTime,
  composedPrimaryAction,
  isEditablePost,
  needsRetry,
  waitingTurnUntil,
} from "../lib/composed-post-row"
import type { ComposerPost } from "../lib/composer-state"
import { invalidateSocialPost } from "../lib/invalidate-social-post"
import { postActionErrorMessage } from "../lib/quota-message"
import { ComposedPostActions, ComposedPostMenu } from "./composed-post-actions"
import { RetryReviewConfirmDialog } from "./retry-resolve-actions"

/**
 * Column widths of the composed posts table, shared by its header, rows and
 * skeleton. The fixed columns total 27rem and the last one fits four 28 px
 * action buttons; the post column takes the rest.
 */
export const COMPOSED_POST_GRID =
  "grid grid-cols-1 items-center gap-3 md:grid-cols-[minmax(0,1fr)_8rem_9rem_10rem] md:gap-0"

/** The narrowest the table gets before its section scrolls: the fixed columns plus 20rem for the post. */
const COMPOSED_TABLE_MIN_WIDTH = "md:min-w-[47rem]"

const BADGE_TONES = {
  draft: STATUS_TONES.draft,
  failed: STATUS_TONES.failed,
  needsReview: STATUS_TONES.needsReview,
  published: STATUS_TONES.published,
  scheduled: STATUS_TONES.pending,
} as const satisfies Record<ComposedPostBadge, string>

const PRIMARY_LABEL_KEYS = {
  approve: "posts.composed.primary.approve",
  continue: "posts.composed.primary.continue",
  view: "actions.view",
  viewError: "posts.composed.primary.viewError",
} as const satisfies Record<ComposedPrimaryAction, string>

const SKELETON_ROWS = 5
const MAX_VISIBLE_PAGES = 3

/** The post's first file as a small square: a picture, a video's first frame, or a mark when there is none. */
export const Thumbnail = ({
  className = "size-16",
  post,
}: {
  className?: string
  post: ComposerPost
}) => {
  const [first] = post.media
  if (first?.kind === "image") {
    return (
      // biome-ignore lint/performance/noImgElement: workspace media thumbnail
      <img
        alt=""
        className={cn("shrink-0 rounded-lg object-cover", className)}
        height={64}
        loading="lazy"
        src={first.url}
        width={64}
      />
    )
  }
  if (first) {
    return (
      <span
        className={cn(
          "relative flex shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted",
          className,
        )}
      >
        <video
          className="size-full object-cover"
          muted
          playsInline
          preload="metadata"
          src={first.url}
          tabIndex={-1}
        />
        <span className="absolute flex size-6 items-center justify-center rounded-full bg-black/60 text-white">
          <PlayIcon aria-hidden className="size-3 fill-current" />
        </span>
      </span>
    )
  }
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground",
        className,
      )}
    >
      <ImageIcon className="size-6" />
    </span>
  )
}

const ComposedPostRow = ({
  post,
  readOnly,
  workspaceId,
}: {
  post: ComposerPost
  readOnly: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const format = useFormatter()
  const queryClient = useQueryClient()
  const statusLabel = useStatusLabel()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [confirmRetry, setConfirmRetry] = useState(false)
  const [isRetrying, setIsRetrying] = useState(false)
  const refresh = () => invalidateSocialPost(queryClient, workspaceId, post.id)
  const onError = (error: Error) =>
    toast.error(postActionErrorMessage(error, t))

  const duplicate = useDuplicatePost(workspaceId)
  const remove = useMutation(
    orpc.socialPostsAPIs.privateDeleteSocialPostAPI.mutationOptions({
      onError,
      onSuccess: async () => {
        setConfirmDelete(false)
        toast.success(t("posts.composed.deleted"))
        await refresh()
      },
    }),
  )
  const retry = useMutation(
    orpc.socialPostsAPIs.privateRetrySocialPostTargetAPI.mutationOptions({
      onError,
      onSuccess: refresh,
    }),
  )

  const badge = composedPostBadge(post)
  const at = composedPostTime(post)
  const editHref = `/space/${workspaceId}/posts/${post.id}/edit`
  const title = post.text?.trim() || t("posts.calendar.noText")
  const canDelete = isEditablePost(post)
  const retryTargets = post.targets.filter(needsRetry)
  // Retrying a destination waiting for review may post twice: ask first.
  const retryNeedsConfirm = retryTargets.some(
    (target) => target.status === "needsReview",
  )
  const busy =
    duplicate.isPending || remove.isPending || retry.isPending || isRetrying
  const retryAll = async () => {
    setIsRetrying(true)
    try {
      await Promise.allSettled(
        retryTargets.map((target) =>
          retry.mutateAsync({ id: post.id, targetId: target.id, workspaceId }),
        ),
      )
    } finally {
      setIsRetrying(false)
    }
  }
  const pages = post.targets.slice(0, MAX_VISIBLE_PAGES)
  const badgeLabel =
    badge === "scheduled"
      ? t("posts.calendar.list.filters.scheduled")
      : statusLabel(badge)
  const primaryLabel = t(PRIMARY_LABEL_KEYS[composedPrimaryAction(post)])
  const actionHandlers = {
    busy,
    canDelete,
    canRetry: retryTargets.length > 0,
    duplicating: duplicate.isPending,
    onDelete: () => setConfirmDelete(true),
    onDuplicate: () => duplicate.mutate({ id: post.id, workspaceId }),
    onRetry: () => {
      if (retryNeedsConfirm) {
        setConfirmRetry(true)
      } else {
        retryAll()
      }
    },
    readOnly,
  }
  const pageAvatars = (
    <>
      <div className="flex -space-x-2">
        {pages.map((target) => (
          <span key={target.id} title={target.destination.name}>
            <ProviderAvatar
              avatar={target.destination.avatar}
              className="size-8 ring-2 ring-card"
              provider={target.provider}
            />
          </span>
        ))}
      </div>
      {post.targets.length > MAX_VISIBLE_PAGES ? (
        <span className="ms-2 text-muted-foreground text-xs">
          +{post.targets.length - MAX_VISIBLE_PAGES}
        </span>
      ) : null}
    </>
  )

  // The blocks the phone card and the table row share; only their size and wording differ.
  const thumbnail = (className?: string) => (
    <Link className="shrink-0 rounded-lg" href={editHref}>
      <Thumbnail className={className} post={post} />
    </Link>
  )
  const titleLink = (className: string) => (
    <Link className={className} href={editHref} title={title}>
      {title}
    </Link>
  )
  const when = (className: string, long: boolean) =>
    at ? (
      <p className={className}>
        {format.dateTime(at, {
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          month: long ? "long" : "short",
          ...(long ? { year: "numeric" } : {}),
        })}
      </p>
    ) : null
  const waitsUntil = post.status === "draft" ? null : waitingTurnUntil(post)
  const turnNote = waitsUntil ? (
    <p className="text-amber-700 text-xs dark:text-amber-300">
      {t("posts.composed.waitingTurn", {
        time: format.dateTime(waitsUntil, {
          hour: "2-digit",
          minute: "2-digit",
        }),
      })}
    </p>
  ) : null
  const badgeChip = (
    <span
      className={cn(
        "rounded px-2 py-0.5 font-medium text-xs",
        BADGE_TONES[badge],
      )}
    >
      {badgeLabel}
    </span>
  )

  return (
    <>
      {/* A phone: one card per post with a single action; the table row below shows from md up. */}
      <div
        className="mx-3 my-2 flex gap-3 rounded-xl border bg-card p-3 md:hidden"
        data-card
      >
        {thumbnail("size-14")}
        <div className="min-w-0 flex-1 space-y-1.5">
          {titleLink("line-clamp-2 font-semibold text-sm hover:text-primary")}
          <div className="flex flex-wrap items-center gap-2">
            {pageAvatars}
            {badgeChip}
          </div>
          {when("text-muted-foreground text-xs", false)}
          {turnNote}
        </div>
        <div className="flex flex-col items-end justify-center gap-2">
          <Link
            className={buttonVariants({ size: "sm", variant: "outline" })}
            data-action
            href={editHref}
          >
            {primaryLabel}
          </Link>
          <ComposedPostMenu {...actionHandlers} />
        </div>
      </div>
      <div
        className={cn(
          COMPOSED_POST_GRID,
          "border-b px-5 py-4 transition-colors last:border-b-0 focus-within:bg-muted/40 hover:bg-muted/40 max-md:hidden",
        )}
        data-row
      >
        <div className="flex min-w-0 gap-4">
          {thumbnail()}
          <div className="min-w-0 space-y-1">
            {titleLink(
              "block max-w-full truncate rounded-sm font-semibold hover:text-primary hover:underline",
            )}
            {when("text-muted-foreground text-sm", true)}
            {turnNote}
          </div>
        </div>
        <div className="flex items-center md:border-s md:ps-4">
          {pageAvatars}
        </div>
        <div className="md:border-s md:ps-4">{badgeChip}</div>
        <ComposedPostActions
          {...actionHandlers}
          canEdit={isEditablePost(post)}
          editHref={editHref}
        />
        <RetryReviewConfirmDialog
          busy={busy}
          onConfirm={retryAll}
          onOpenChange={setConfirmRetry}
          open={confirmRetry}
        />
        <AlertDialog onOpenChange={setConfirmDelete} open={confirmDelete}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {t("posts.composed.deleteTitle")}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {t("posts.composed.deleteDescription")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("actions.cancel")}</AlertDialogCancel>
              <Button
                disabled={remove.isPending}
                onClick={() => remove.mutate({ id: post.id, workspaceId })}
                variant="destructive"
              >
                {t("actions.delete")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </>
  )
}

const EMPTY_KEYS = {
  drafts: "posts.calendar.list.empty.drafts",
  needsAttention: "posts.calendar.list.empty.needsAttention",
  published: "posts.calendar.list.empty.published",
  scheduled: "posts.calendar.list.empty.scheduled",
} as const satisfies Record<SocialPostBucket, string>

/**
 * The composed posts of one bucket in the Posts tab's table frame: Post, Pages,
 * Status and Actions columns, newest first, paged with "Load more".
 */
export const ComposedPostsTable = ({
  bucket,
  narrowing,
  readOnly,
  workspaceId,
}: {
  bucket: SocialPostBucket
  narrowing: ComposedNarrowing
  readOnly: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const posts = useComposedPosts(workspaceId, bucket, narrowing)

  return (
    <div>
      <div className={COMPOSED_TABLE_MIN_WIDTH}>
        <div
          className={cn(
            COMPOSED_POST_GRID,
            "hidden border-b px-5 py-5 font-semibold text-sm md:grid",
          )}
        >
          <span>{t("posts.columns.content")}</span>
          <span className="border-s ps-4">{t("posts.columns.pages")}</span>
          <span className="border-s ps-4">{t("posts.columns.status")}</span>
          <span className="border-s ps-4">{t("actions.actions")}</span>
        </div>
        {posts.isLoading
          ? Array.from({ length: SKELETON_ROWS }, (_, index) => (
              <div
                className={cn(COMPOSED_POST_GRID, "border-b px-5 py-4")}
                key={`skeleton-${index.toString()}`}
              >
                <div className="flex gap-3">
                  <Skeleton className="size-16 rounded-lg" />
                  <Skeleton className="h-4 w-64 max-w-full" />
                </div>
                <Skeleton className="hidden h-8 w-20 md:block" />
                <Skeleton className="hidden h-6 w-20 md:block" />
                <Skeleton className="hidden size-8 md:block" />
              </div>
            ))
          : posts.posts.map((post) => (
              <ComposedPostRow
                key={post.id}
                post={post}
                readOnly={readOnly}
                workspaceId={workspaceId}
              />
            ))}
      </div>
      {posts.isError ? (
        <div className="flex items-center justify-center gap-2 p-6 text-destructive text-sm">
          {t("posts.calendar.loadError")}
          <Button onClick={() => posts.refetch()} size="sm" variant="ghost">
            {t("posts.calendar.retry")}
          </Button>
        </div>
      ) : null}
      {!(posts.isLoading || posts.isError) && posts.posts.length === 0 ? (
        <p className="p-6 text-center text-muted-foreground text-sm">
          {t(EMPTY_KEYS[bucket])}
        </p>
      ) : null}
      {posts.hasMore ? (
        <div className="flex justify-center border-t p-4">
          <Button
            disabled={posts.isLoadingMore}
            onClick={posts.loadMore}
            variant="outline"
          >
            {posts.isLoadingMore ? (
              <Loader2Icon className="animate-spin" />
            ) : null}
            {t("posts.loadMore")}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
