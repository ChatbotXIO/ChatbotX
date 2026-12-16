"use client"

import type { SocialProvider } from "@chatbotx.io/database/partials"
import { ORPCError } from "@orpc/client"
import { useTimeZone, useTranslations } from "next-intl"
import type { Dispatch } from "react"
import { toast } from "sonner"
import {
  postsListUrl,
  type SubmitOutcome,
  viewFilterAfterSave,
} from "@/features/social-posts/lib/list-filter"
import { postActionErrorMessage } from "@/features/social-posts/lib/quota-message"
import { isClientError } from "../lib/client-error"
import {
  type GuidedFlowAction,
  type GuidedFlowState,
  usableTime,
} from "../lib/guided-flow-state"
import { moveMediaJobs } from "../lib/media-job-memory"
import { useAiStudioUpdate } from "./use-ai-studio-update"
import { type GuidedSaveMode, useGuidedSave } from "./use-guided-save"

const CHANGED_CODE = "socialPostChangedMeanwhile"
const NOT_EDITABLE_CODE = "socialPostNotEditable"
const NOT_FOUND = 404

type Kept =
  | { kind: "saved"; id: string | null }
  | { kind: "closed" }
  | { kind: "failed" }

/**
 * How the guided flow keeps its post: saving a draft (`keep`), opening the
 * composer on it, and the last step's save, schedule or publish (`submit`).
 * Each says how it went and moves the seller on; see `keep` for the refusals.
 */
export const useGuidedKeep = ({
  dispatch,
  existingPostId,
  existingUpdatedAt,
  navigate,
  providerOf,
  state,
  unsavedKey,
  workspaceId,
}: {
  dispatch: Dispatch<GuidedFlowAction>
  existingPostId: string | null
  existingUpdatedAt: number | null
  /** Leaves the page without the unsaved-changes question (the flow has just saved). */
  navigate: (href: string) => void
  providerOf: (destinationId: string) => SocialProvider | undefined
  state: GuidedFlowState
  /** The key the media jobs of a post that is not saved yet are remembered under. */
  unsavedKey: string
  workspaceId: string
}) => {
  const t = useTranslations()
  const timezone = useTimeZone() ?? "UTC"
  const saver = useGuidedSave({
    existingPostId,
    existingUpdatedAt,
    onFilesSaved: (saved) => dispatch({ saved, type: "savedFiles" }),
    providerOf,
    workspaceId,
  })
  const studio = useAiStudioUpdate(workspaceId)
  /**
   * The draft leaves "In progress" (best effort: a stale entry only opens the
   * composer when resumed), but only while the server still holds the state
   * this tab saved: another tab's newer one is left alone.
   */
  const forgetGuided = (id: string) => {
    const savedAt = saver.savedAt()
    if (savedAt !== null) {
      studio.mutate({
        expectGuidedSavedAt: savedAt,
        guided: null,
        id,
        workspaceId,
      })
    }
  }
  const postsPath = `/space/${workspaceId}/posts`
  const close = () => navigate(postsPath)
  /** Closes on the list tab that holds the post just saved. */
  const closeAfter = (outcome: SubmitOutcome) => {
    const show = viewFilterAfterSave(outcome)
    navigate(show ? postsListUrl(workspaceId, show) : postsPath)
  }

  /**
   * Saves, and says how it went. A refusal that will not go away (the post is
   * gone, was changed elsewhere, or cannot be edited any more) must not trap
   * the seller: the flow closes (to the composer when the post is still there,
   * else to the Posts list) and forgets the half-made entry. Any other refusal
   * (a used-up quota, content the networks refuse) closes it only when the
   * server already holds what the seller made (a new post's create went
   * through before its publish was refused): the composer shows it and the
   * issues. Otherwise the flow stays open with the error, as on a network or
   * server failure, so unsaved edits are never lost.
   */
  const keep = async (
    next: GuidedFlowState,
    mode: GuidedSaveMode = { kind: "draft" },
    options?: { inProgress?: boolean },
  ): Promise<Kept> => {
    try {
      const id = await saver.save(next, mode, options)
      if (id) {
        // The post has an id now: the media jobs it is waiting on follow it.
        moveMediaJobs(workspaceId, unsavedKey, id)
      }
      return { id, kind: "saved" }
    } catch (error) {
      const id = saver.postId()
      if (error instanceof ORPCError && error.code === CHANGED_CODE && id) {
        forgetGuided(id)
        toast.info(t("socialPostsAi.guided.changedElsewhere"))
        navigate(`${postsPath}/${id}/edit`)
        return { kind: "closed" }
      }
      toast.error(
        postActionErrorMessage(
          error instanceof Error ? error : new Error(String(error)),
          t,
        ),
      )
      if (!isClientError(error)) {
        return { kind: "failed" }
      }
      // A post that is gone has nowhere to go.
      if (error.status === NOT_FOUND) {
        close()
        return { kind: "closed" }
      }
      // The composer can show and fix it: what was made is saved there, or
      // the post cannot take an edit any more.
      if (id && (saver.holdsContent() || error.code === NOT_EDITABLE_CODE)) {
        forgetGuided(id)
        navigate(`${postsPath}/${id}/edit`)
        return { kind: "closed" }
      }
      return { kind: "failed" }
    }
  }

  const openComposer = async (next: GuidedFlowState = state) => {
    // The composer owns the post from here: it is no longer "in progress"
    // (the save keeps its product, so the composer offers its images).
    const kept = await keep(next, { kind: "draft" }, { inProgress: false })
    if (kept.kind === "saved" && kept.id) {
      navigate(`${postsPath}/${kept.id}/edit`)
    } else if (kept.kind === "saved") {
      navigate(`${postsPath}/create?mode=write`)
    }
  }

  const submit = async () => {
    const time = usableTime(state.time)
    if (state.time !== null && time === null) {
      // The chosen time passed while the seller was reviewing: pick again.
      dispatch({ step: 4, type: "goTo" })
      return
    }
    const mode: GuidedSaveMode = (() => {
      if (time === "now") {
        return { kind: "now" }
      }
      return typeof time === "object" && time !== null
        ? { at: time.at, kind: "at", timezone }
        : { kind: "draft" }
    })()
    const kept = await keep(state, mode)
    if (kept.kind === "saved" && kept.id) {
      toast.success(
        t(
          mode.kind === "draft"
            ? "composer.draftSaved"
            : "socialPostsAi.guided.step5.done",
        ),
      )
      closeAfter(mode.kind === "at" ? "scheduled" : mode.kind)
    }
  }

  return {
    close,
    closeAfter,
    isSaving: saver.isSaving,
    keep,
    openComposer,
    postId: saver.postId,
    submit,
  }
}
