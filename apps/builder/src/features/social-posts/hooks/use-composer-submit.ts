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

const CHANGED_MEANWHILE_CODE = "socialPostChangedMeanwhile"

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

const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error))

const earlierPostData = z.object({ socialPostId: z.string() })

/** The post an earlier press of this editor made with other content, when the server names it. */
const earlierPostOf = (error: Error): string | null => {
  if (!(error instanceof ORPCError) || error.code !== "socialPostKeyConflict") {
    return null
  }
  return earlierPostData.safeParse(error.data).data?.socialPostId ?? null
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
  language,
  onCreated,
  onFilesSaved,
  repeat,
  signatureId,
  socialPost,
  version,
  workspaceId,
}: {
  /** The text came from the idea cards: kept for the post's own address. */
  aiFilled: boolean
  /** Moves the page on after a save; the unsaved-edit guard's own `navigate`, so the save does not ask "Leave page?". */
  navigate?: (href: string) => void
  content: ComposerContent
  /** The language picked for the AI before the post existed; kept with the new draft. */
  language: string | null
  /** The save landed (`post` as saved); files sent by address became library files, which the composer swaps into its state. */
  onFilesSaved?: (saved: SavedFiles, post: ComposerPost) => void
  /** A new post was saved: its id, before the page moves to it (AI media jobs follow it). */
  onCreated?: (postId: string) => void
  repeat: RecurrenceRule | null
  signatureId: string | null | undefined
  socialPost: ComposerPost | undefined
  /**
   * The `updatedAt` the editor's content started from: an update of a post
   * changed elsewhere since is refused (`changedElsewhere`), never stored over it.
   */
  version: Date | undefined
  workspaceId: string
}) => {
  const t = useTranslations()
  const router = useRouter()
  const queryClient = useQueryClient()
  // `finish` refreshes the post's queries itself.
  const keepStudio = useAiStudioUpdate(workspaceId, { refresh: false })
  const base = `/space/${workspaceId}/posts`
  // One key for the whole new post: pressed again after a lost answer, the
  // server returns the post it already made instead of a second one.
  const [createKey] = useState(() => crypto.randomUUID())
  // Issues the server refused the post with; an edit makes them stale.
  const [refusedIssues, setRefusedIssues] = useState<ComposerIssue[]>([])

  const go = navigate ?? ((href: string) => router.push(href))
  const [overwrite, setOverwrite] = useState<(() => void) | null>(null)

  const onError = (error: Error) => {
    const earlierPostId = earlierPostOf(error)
    if (earlierPostId) {
      toast.error(postActionErrorMessage(error, t), {
        action: {
          label: t("posts.calendar.openPost"),
          onClick: () => go(`${base}/${earlierPostId}/edit`),
        },
      })
      return
    }
    const refused = refusalIssues(error)
    if (refused) {
      setRefusedIssues(refused)
      toast.error(t("composer.publishRefused"))
      return
    }
    toast.error(postActionErrorMessage(error, t))
  }
  /** The content is stored: the editor takes over its files and version. */
  const adopt = (post: ComposerPost, sent: Partial<ComposerContent>) => {
    // Files sent by address (a product's image) are library files now: the
    // media jobs pressed with the address and the composer's own state change
    // together, or a finished job would see files it was not pressed with.
    const becameLibrary = savedFilesOf(sent, post)
    remapMediaJobContexts(workspaceId, becameLibrary)
    onFilesSaved?.(becameLibrary, post)
    if (!socialPost) {
      onCreated?.(post.id)
    }
  }
  /**
   * A new draft reopens on its own address: the server keeps what the AI needs
   * there. Losing it only drops the gap chips and the language.
   */
  const keepForReopening = async (postId: string) => {
    if (socialPost || !(aiFilled || language)) {
      return
    }
    await keepStudio
      .mutateAsync({
        aiFilled: aiFilled || undefined,
        id: postId,
        language: language ?? undefined,
        workspaceId,
      })
      .catch(() => null)
  }
  // Saving or publishing a post ends on the list; a saved draft stays editable.
  const finish = async (post: ComposerPost, outcome: SubmitOutcome) => {
    const leaveToast = LEAVE_TOASTS[outcome]
    if (!leaveToast) {
      await keepForReopening(post.id)
    }
    await invalidateSocialPost(queryClient, workspaceId, post.id)
    const viewFilter = viewFilterAfterSave(outcome)
    const listUrl = viewFilter ? postsListUrl(workspaceId, viewFilter) : base
    if (leaveToast) {
      toast.success(t(leaveToast))
      go(listUrl)
      return
    }
    toast.success(t("composer.draftSaved"), {
      action: {
        label: t("composer.viewPosts"),
        onClick: () => router.push(listUrl),
      },
    })
    if (!socialPost) {
      go(`${base}/${post.id}/edit`)
    }
  }

  const create = useMutation(
    orpc.socialPostsAPIs.privateCreateSocialPostAPI.mutationOptions(),
  )
  const update = useMutation(
    orpc.socialPostsAPIs.privateUpdateSocialPostAPI.mutationOptions(),
  )
  const publishSaved = useMutation(
    orpc.socialPostsAPIs.privatePublishSocialPostAPI.mutationOptions(),
  )

  /**
   * Stores the content, then publishes it when asked: two steps, so a refused
   * publish never hides that the content is already stored (the editor goes on
   * from that version, and a new post reopens as its draft).
   */
  const run = async (
    store: () => Promise<ComposerPost>,
    sent: Partial<ComposerContent>,
    outcome: SubmitOutcome,
  ) => {
    const saved = await store()
    adopt(saved, sent)
    if (outcome !== "now") {
      await finish(saved, outcome)
      return
    }
    try {
      const published = await publishSaved.mutateAsync({
        id: saved.id,
        workspaceId,
      })
      await finish(published, outcome)
    } catch (error) {
      onError(asError(error))
      await keepForReopening(saved.id)
      await invalidateSocialPost(queryClient, workspaceId, saved.id)
      if (!socialPost) {
        go(`${base}/${saved.id}/edit`)
      }
    }
  }
  type CreateBody = Omit<
    Parameters<typeof create.mutateAsync>[0],
    "idempotencyKey" | "workspaceId"
  >
  const createPost = async (body: CreateBody, outcome: SubmitOutcome) => {
    setRefusedIssues([])
    try {
      await run(
        () =>
          create.mutateAsync({
            ...body,
            idempotencyKey: createKey,
            workspaceId,
          }),
        body,
        outcome,
      )
    } catch (error) {
      onError(asError(error))
    }
  }
  type UpdateBody = Omit<
    Parameters<typeof update.mutateAsync>[0],
    "id" | "onlyIfUnchangedSince" | "workspaceId"
  >
  const updatePost = async (
    id: string,
    body: UpdateBody,
    outcome: SubmitOutcome,
    over: "anyVersion" | "thisVersion" = "thisVersion",
  ) => {
    setRefusedIssues([])
    setOverwrite(null)
    try {
      await run(
        () =>
          update.mutateAsync({
            ...body,
            id,
            onlyIfUnchangedSince: over === "anyVersion" ? undefined : version,
            workspaceId,
          }),
        body,
        outcome,
      )
    } catch (error) {
      if (error instanceof ORPCError && error.code === CHANGED_MEANWHILE_CODE) {
        // The person chooses in a dialog (`changedElsewhere`).
        setOverwrite(() => () => updatePost(id, body, outcome, "anyVersion"))
        return
      }
      onError(asError(error))
    }
  }

  /**
   * `plannedAt` is the time picked in "Publish at" when the post is saved as a
   * draft: it only places the draft on its day (nothing is scheduled). `null`
   * forgets an earlier one; a repeating post is never given one.
   */
  const save = (publish: "draft" | "now", plannedAt: Date | null = null) => {
    // Own destination times only mean something to "Schedule": a draft or an
    // immediate publish never carries them.
    const unscheduled = withoutTargetTimes(content)
    const planned =
      publish === "draft" && repeat === null ? plannedAt : undefined
    if (!socialPost) {
      createPost(
        {
          ...unscheduled,
          plannedAt: planned?.toISOString(),
          recurrence: repeat ?? undefined,
          signatureId: signatureId ?? undefined,
        },
        publish,
      )
      return
    }
    // `undefined` leaves the planned time alone, `null` forgets it. A post
    // waiting for approval keeps its time (clearing it is refused, 422): it can
    // be moved but not removed.
    const keepsTime = isWaitingForApproval(socialPost.approvalState)
    updatePost(
      socialPost.id,
      {
        ...unscheduled,
        plannedAt:
          planned === undefined || (planned === null && keepsTime)
            ? undefined
            : (planned?.toISOString() ?? null),
        recurrence: repeatToSend(repeat, socialPost),
      },
      publish,
    )
  }
  const submitTimed = (
    when: Pick<UpdateBody, "queue" | "scheduledAt" | "timezone">,
  ) => {
    if (socialPost) {
      updatePost(socialPost.id, { ...content, ...when }, "scheduled")
    } else {
      createPost(
        { ...content, ...when, signatureId: signatureId ?? undefined },
        "scheduled",
      )
    }
  }
  /**
   * Schedules at the picked time; a destination with a time of its own keeps
   * it. With no picked time every destination must have its own.
   */
  const schedule = (scheduleInstant: Date | undefined, timezone: string) => {
    if (scheduleInstant || everyTargetTimed(content)) {
      submitTimed({ scheduledAt: scheduleInstant?.toISOString(), timezone })
    }
  }
  /** Puts every destination in its queue: the next free posting time, or the top. */
  const enqueue = (position: SocialQueuePosition) =>
    submitTimed({ queue: position })

  return {
    /** The last save was refused because the post changed elsewhere; `null` otherwise. */
    changedElsewhere: overwrite
      ? {
          dismiss: () => setOverwrite(null),
          /** Sends the same save again, over the other edit. */
          overwrite,
        }
      : null,
    clearRefusedIssues: () => setRefusedIssues([]),
    enqueue,
    isSaving: create.isPending || update.isPending || publishSaved.isPending,
    refusedIssues,
    save,
    schedule,
  }
}
