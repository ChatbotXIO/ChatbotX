import type { RecurrenceRule } from "@chatbotx.io/utils/recurrence"
import type { SocialQueuePosition } from "@chatbotx.io/utils/social-post"
import { ORPCError } from "@orpc/client"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { z } from "zod"
import { useAiStudioUpdate } from "@/features/social-posts-ai/hooks/use-ai-studio-update"
import { remapMediaJobContexts } from "@/features/social-posts-ai/lib/media-job-memory"
import {
  type SavedFiles,
  savedFilesOf,
} from "@/features/social-posts-ai/lib/saved-files"
import { orpc } from "@/lib/orpc/query"
import { repeatToSend } from "../components/repeat-control"
import { isWaitingForApproval } from "../lib/approval"
import {
  type ComposerContent,
  type ComposerIssue,
  type ComposerPost,
  everyTargetTimed,
  withoutTargetTimes,
} from "../lib/composer-state"
import { invalidateSocialPost } from "../lib/invalidate-social-post"
import {
  postsListUrl,
  type SubmitOutcome,
  viewFilterAfterSave,
} from "../lib/list-filter"
import { postActionErrorMessage } from "../lib/quota-message"
import { socialPostIssueResource } from "../schema"

/** The toast of an outcome that ends on the list; a draft stays on the page. */
const LEAVE_TOASTS: Partial<
  Record<SubmitOutcome, "composer.publishStarted" | "composer.scheduled">
> = {
  now: "composer.publishStarted",
  scheduled: "composer.scheduled",
}

const refusedPostData = z.object({ issues: z.array(socialPostIssueResource) })

/** The issues of a post the server refused whole (422), or `null` for any other error. */
export const refusalIssues = (error: Error): ComposerIssue[] | null => {
  if (
    !(error instanceof ORPCError) ||
    error.code !== "socialPostContentInvalid"
  ) {
    return null
  }
  const parsed = refusedPostData.safeParse(error.data)
  return parsed.success ? parsed.data.issues : null
}

/**
 * Where a saved post lands. A shared time, a queue or a time of its own on any
 * destination schedules it (drafts and immediate publishes never carry the
 * destinations' own times: `save` strips them).
 */
export const outcomeOf = (variables: {
  publish?: string
  queue?: string
  scheduledAt?: string
  targets?: readonly { scheduledAt?: string }[]
}): SubmitOutcome => {
  const hasOwnTimes =
    variables.targets?.some((target) => Boolean(target.scheduledAt)) ?? false
  if (variables.scheduledAt || variables.queue || hasOwnTimes) {
    return "scheduled"
  }
  if (variables.publish === "now") {
    return "now"
  }
  return "draft"
}

/**
 * Saving, publishing and scheduling a composed post: the create/update
 * mutations, the refusal issues the server answers with, and where each
 * outcome lands afterwards.
 */
export const useComposerSubmit = ({
  aiFilled,
  navigate,
  content,
  onCreated,
  onFilesSaved,
  repeat,
  signatureId,
  socialPost,
  workspaceId,
}: {
  /** The text came from the idea cards: kept for the post's own address. */
  aiFilled: boolean
  /** Moves the page on after a save; the unsaved-edit guard's own `navigate`, so the save does not ask "Leave page?". */
  navigate?: (href: string) => void
  content: ComposerContent
  /** The save landed (`post` as saved); files sent by address became library files, which the composer swaps into its state. */
  onFilesSaved?: (saved: SavedFiles, post: ComposerPost) => void
  /** A new post was saved: its id, before the page moves to it (AI media jobs follow it). */
  onCreated?: (postId: string) => void
  repeat: RecurrenceRule | null
  signatureId: string | null | undefined
  socialPost: ComposerPost | undefined
  workspaceId: string
}) => {
  const t = useTranslations()
  const router = useRouter()
  const queryClient = useQueryClient()
  // `finish` refreshes the post's queries itself.
  const keepAiFilled = useAiStudioUpdate(workspaceId, { refresh: false })
  const base = `/space/${workspaceId}/posts`
  // Issues the server refused the post with; an edit makes them stale.
  const [refusedIssues, setRefusedIssues] = useState<ComposerIssue[]>([])

  const onError = (error: Error) => {
    const refused = refusalIssues(error)
    if (refused) {
      setRefusedIssues(refused)
      toast.error(t("composer.publishRefused"))
      return
    }
    toast.error(postActionErrorMessage(error, t))
  }
  const go = navigate ?? ((href: string) => router.push(href))
  // Saving or publishing a post ends on the list; a saved draft stays editable.
  const finish = async (
    post: ComposerPost,
    outcome: SubmitOutcome,
    sent: Partial<ComposerContent>,
  ) => {
    // Files sent by address (a product's image) are library files now: the
    // media jobs pressed with the address and the composer's own state change
    // together, or a finished job would see files it was not pressed with.
    const becameLibrary = savedFilesOf(sent, post)
    remapMediaJobContexts(workspaceId, becameLibrary)
    onFilesSaved?.(becameLibrary, post)
    if (!socialPost) {
      onCreated?.(post.id)
    }
    const leaveToast = LEAVE_TOASTS[outcome]
    if (!(socialPost || leaveToast) && aiFilled) {
      // The new draft reopens on its own address: the server keeps the mark
      // for it. Losing it only drops the gap chips, never the saved post.
      await keepAiFilled
        .mutateAsync({ aiFilled: true, id: post.id, workspaceId })
        .catch(() => null)
    }
    await invalidateSocialPost(queryClient, workspaceId, post.id)
    const viewFilter = viewFilterAfterSave(outcome)
    const action = viewFilter
      ? {
          label: t("composer.viewPosts"),
          onClick: () => router.push(postsListUrl(workspaceId, viewFilter)),
        }
      : undefined
    if (leaveToast) {
      toast.success(t(leaveToast), { action })
      go(base)
      return
    }
    toast.success(t("composer.draftSaved"), { action })
    if (!socialPost) {
      go(`${base}/${post.id}/edit`)
    }
  }

  const create = useMutation(
    orpc.socialPostsAPIs.privateCreateSocialPostAPI.mutationOptions({
      onError,
      onSuccess: (post, variables) =>
        finish(post, outcomeOf(variables), variables),
    }),
  )
  const update = useMutation(
    orpc.socialPostsAPIs.privateUpdateSocialPostAPI.mutationOptions({
      onError,
      onSuccess: (post, variables) =>
        finish(post, outcomeOf(variables), variables),
    }),
  )

  /**
   * `plannedAt` is the time picked in "Publish at" when the post is saved as a
   * draft: it only places the draft on its day (nothing is scheduled). `null`
   * forgets an earlier one; a repeating post is never given one.
   */
  const save = (publish: "draft" | "now", plannedAt: Date | null = null) => {
    setRefusedIssues([])
    // Own destination times only mean something to "Schedule": a draft or an
    // immediate publish never carries them.
    const unscheduled = withoutTargetTimes(content)
    const planned =
      publish === "draft" && repeat === null ? plannedAt : undefined
    // `undefined` leaves the planned time alone, `null` forgets it. A post
    // waiting for approval keeps its time (clearing it is refused, 422): it can
    // be moved but not removed.
    const keepsTime = isWaitingForApproval(socialPost?.approvalState)
    const plannedAtOnUpdate =
      planned === undefined || (planned === null && keepsTime)
        ? undefined
        : (planned?.toISOString() ?? null)
    if (socialPost) {
      const recurrence = repeatToSend(repeat, socialPost)
      update.mutate({
        ...unscheduled,
        id: socialPost.id,
        plannedAt: plannedAtOnUpdate,
        publish: publish === "now" ? "now" : undefined,
        recurrence,
        workspaceId,
      })
    } else {
      create.mutate({
        ...unscheduled,
        plannedAt: planned?.toISOString(),
        publish,
        recurrence: repeat ?? undefined,
        signatureId: signatureId ?? undefined,
        workspaceId,
      })
    }
  }
  /**
   * Schedules at the picked time; a destination with a time of its own keeps
   * it. With no picked time every destination must have its own.
   */
  const schedule = (scheduleInstant: Date | undefined, timezone: string) => {
    if (!(scheduleInstant || everyTargetTimed(content))) {
      return
    }
    setRefusedIssues([])
    const when = scheduleInstant
      ? { scheduledAt: scheduleInstant.toISOString(), timezone }
      : { timezone }
    if (socialPost) {
      update.mutate({ ...content, ...when, id: socialPost.id, workspaceId })
    } else {
      create.mutate({
        ...content,
        ...when,
        signatureId: signatureId ?? undefined,
        workspaceId,
      })
    }
  }
  /** Puts every destination in its queue: the next free posting time, or the top. */
  const enqueue = (position: SocialQueuePosition) => {
    setRefusedIssues([])
    if (socialPost) {
      update.mutate({
        ...content,
        id: socialPost.id,
        queue: position,
        workspaceId,
      })
    } else {
      create.mutate({
        ...content,
        queue: position,
        signatureId: signatureId ?? undefined,
        workspaceId,
      })
    }
  }

  return {
    clearRefusedIssues: () => setRefusedIssues([]),
    enqueue,
    isSaving: create.isPending || update.isPending,
    refusedIssues,
    save,
    schedule,
  }
}
