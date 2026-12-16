"use client"

import { buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { POST_PUBLISHING_RULES } from "@chatbotx.io/utils/post-publishing"
import { isSentBackToDraft } from "@chatbotx.io/utils/social-post"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { ExternalLinkIcon, Loader2Icon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { toast } from "sonner"
import { ProviderAvatar } from "@/features/social-accounts/components/provider-avatar"
import { orpc } from "@/lib/orpc/query"
import { useRemovalTracker } from "../hooks/use-removal-tracker"
import { useRemoveFromChannels } from "../hooks/use-remove-from-channels"
import { STATUS_TONES } from "../lib/calendar-tones"
import { type ComposerPost, PROVIDER_LABELS } from "../lib/composer-state"
import { invalidateSocialPost } from "../lib/invalidate-social-post"
import { postActionErrorMessage } from "../lib/quota-message"
import { FailureNote } from "./failure-note"
import { PartStatusList } from "./part-status-list"
import { RemoveDialog } from "./remove-dialog"
import { RetryResolveActions } from "./retry-resolve-actions"

type TargetStatus = ComposerPost["targets"][number]["status"]

type PostTarget = ComposerPost["targets"][number]

/**
 * Whether the post's destinations show their states: one moved on, or one is
 * pending with a reason (sent back to draft for lack of messages, or waiting
 * to retry after an error).
 */
export const hasTargetStates = (targets: readonly PostTarget[]): boolean =>
  targets.some(
    (target) => target.status !== "pending" || Boolean(target.errorCode),
  )

/** A published destination on a network with a delete function, not yet taken down. */
const isRemovable = (target: PostTarget): boolean =>
  target.status === "published" &&
  !target.removedAt &&
  POST_PUBLISHING_RULES[target.provider].canRemove

/** Whether a row has a button of its own: the post to look at, or one to take down. */
const hasActions = (target: PostTarget): boolean =>
  Boolean(target.permalink && !target.removedAt) || isRemovable(target)

/** One state per page, the last thing that happened to it: a post taken down no longer reads "Published". */
const TargetBadge = ({
  label,
  target,
}: {
  label: string
  target: PostTarget
}) => {
  const t = useTranslations()
  const isDraft = target.status === "pending" && !target.scheduledAt
  const shown = (() => {
    if (target.removedAt) {
      return {
        label: t("composer.removedFromChannel"),
        tone: STATUS_TONES.cancelled,
      }
    }
    return isDraft
      ? { label: t("posts.calendar.status.draft"), tone: STATUS_TONES.draft }
      : { label, tone: STATUS_TONES[target.status] }
  })()
  return (
    <span className={cn("rounded px-2 py-0.5 font-medium text-xs", shown.tone)}>
      {shown.label}
    </span>
  )
}

const useStatusLabels = (): Record<TargetStatus, string> => {
  const t = useTranslations()
  return {
    cancelled: t("composer.status.cancelled"),
    failed: t("composer.status.failed"),
    needsReview: t("composer.status.needsReview"),
    pending: t("composer.status.pending"),
    processing: t("composer.status.processing"),
    published: t("composer.status.published"),
    publishing: t("composer.status.publishing"),
  }
}

/**
 * Where each destination of a saved post stands. A failed one can be retried;
 * one waiting for review can be retried or marked as published.
 */
export const TargetStatusList = ({
  disabled,
  post,
  retryLocked = false,
  workspaceId,
}: {
  disabled: boolean
  post: ComposerPost
  /** An unsaved edit: Retry would publish the saved post, not what is shown. */
  retryLocked?: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const format = useFormatter()
  const labels = useStatusLabels()
  const at = (date: Date) =>
    format.dateTime(date, { dateStyle: "short", timeStyle: "short" })
  /** When it went out and was taken down, else when it is due. */
  const timesOf = (target: PostTarget): string[] => {
    if (target.publishedAt) {
      return [
        t("composer.publishedOn", { time: at(target.publishedAt) }),
        ...(target.removedAt
          ? [t("composer.removedOn", { time: at(target.removedAt) })]
          : []),
      ]
    }
    return target.status === "pending" && target.scheduledAt
      ? [t("composer.dueOn", { time: at(target.scheduledAt) })]
      : []
  }
  const queryClient = useQueryClient()
  const refresh = () => invalidateSocialPost(queryClient, workspaceId, post.id)
  const mutationOptions = {
    onError: (error: Error) => toast.error(postActionErrorMessage(error, t)),
    onSuccess: refresh,
  }
  const retry = useMutation(
    orpc.socialPostsAPIs.privateRetrySocialPostTargetAPI.mutationOptions(
      mutationOptions,
    ),
  )
  const resolve = useMutation(
    orpc.socialPostsAPIs.privateResolveSocialPostTargetAPI.mutationOptions(
      mutationOptions,
    ),
  )
  const { removing, track } = useRemovalTracker({
    post,
    refetch: async () => {
      const startedAt = Date.now()
      const queryKey = orpc.socialPostsAPIs.privateGetSocialPostAPI.key({
        input: { id: post.id, workspaceId },
      })
      await queryClient.refetchQueries({ queryKey }, { cancelRefetch: false })
      const state = queryClient.getQueryState(
        orpc.socialPostsAPIs.privateGetSocialPostAPI.queryKey({
          input: { id: post.id, workspaceId },
        }),
      )
      return state?.status === "success" && state.dataUpdatedAt >= startedAt
    },
  })
  const removal = useRemoveFromChannels({
    onQueued: track,
    postId: post.id,
    workspaceId,
  })
  const busy =
    disabled || retry.isPending || resolve.isPending || removal.isPending
  const removableCount = post.targets.filter(isRemovable).length

  return (
    <section aria-labelledby="composer-status" className="space-y-2">
      <h2 className="font-semibold text-sm" id="composer-status">
        {t("composer.targetsStatus")}
      </h2>
      {removableCount > 1 ? (
        <RemoveDialog
          busy={busy}
          confirmLabel={t("composer.removeFromChannelsConfirm")}
          description={t("composer.removeFromChannelsDescription")}
          onConfirm={removal.removeAll}
          title={t("composer.removeFromChannelsTitle")}
          triggerLabel={t("composer.removeFromAllChannels")}
        />
      ) : null}
      <ul className="space-y-2">
        {post.targets.map((target) => (
          <li
            className="space-y-2.5 rounded-xl border bg-card p-4 text-sm"
            key={target.id}
          >
            <div className="flex items-start gap-3">
              <ProviderAvatar
                avatar={target.destination.avatar}
                className="size-10"
                provider={target.provider}
              />
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="truncate font-semibold">
                    {target.destination.name}
                  </span>
                  <TargetBadge label={labels[target.status]} target={target} />
                </div>
                <p className="text-muted-foreground text-xs">
                  {[PROVIDER_LABELS[target.provider], ...timesOf(target)].join(
                    " · ",
                  )}
                </p>
              </div>
            </div>
            {hasActions(target) || removing.has(target.id) ? (
              <div className="flex flex-wrap items-center gap-2">
                {target.permalink && !target.removedAt ? (
                  <a
                    className={buttonVariants({
                      size: "sm",
                      variant: "outline",
                    })}
                    href={target.permalink}
                    rel="noreferrer"
                    target="_blank"
                  >
                    {t("composer.viewOnNetwork", {
                      network: PROVIDER_LABELS[target.provider],
                    })}
                    <ExternalLinkIcon aria-hidden />
                  </a>
                ) : null}
                {isRemovable(target) ? (
                  <RemoveDialog
                    busy={busy || removing.has(target.id)}
                    confirmLabel={t("composer.removeTargetConfirm")}
                    description={t("composer.removeTargetDescription", {
                      destination: target.destination.name,
                      network: PROVIDER_LABELS[target.provider],
                    })}
                    onConfirm={() => removal.removeOne(target.id)}
                    title={t("composer.removeTargetTitle", {
                      destination: target.destination.name,
                    })}
                    triggerLabel={t("composer.removeTarget")}
                  />
                ) : null}
                {removing.has(target.id) ? (
                  <span className="inline-flex items-center gap-1 text-muted-foreground">
                    <Loader2Icon aria-hidden className="size-3 animate-spin" />
                    {t("composer.removing")}
                  </span>
                ) : null}
              </div>
            ) : null}
            <FailureNote failure={target} />
            {target.parts.length > 0 ? (
              <PartStatusList
                busy={busy}
                labels={labels}
                onResolve={(partId) =>
                  resolve.mutate({
                    id: post.id,
                    outcome: "published",
                    partId,
                    targetId: target.id,
                    workspaceId,
                  })
                }
                onRetry={(partId) =>
                  retry.mutate({
                    id: post.id,
                    partId,
                    targetId: target.id,
                    workspaceId,
                  })
                }
                parts={target.parts}
              />
            ) : null}
            {(target.status === "failed" ||
              target.status === "needsReview" ||
              isSentBackToDraft(target)) &&
            !(target.externalPostId && target.parts.length > 0) ? (
              <RetryResolveActions
                busy={busy || retryLocked}
                canResolve={
                  target.status === "needsReview" && target.parts.length === 0
                }
                needsReview={target.status === "needsReview"}
                onResolve={() =>
                  resolve.mutate({
                    id: post.id,
                    outcome: "published",
                    targetId: target.id,
                    workspaceId,
                  })
                }
                onRetry={() =>
                  retry.mutate({
                    id: post.id,
                    targetId: target.id,
                    workspaceId,
                  })
                }
              />
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}
