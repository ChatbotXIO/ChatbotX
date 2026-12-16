"use client"

import type { SocialProvider } from "@chatbotx.io/database/partials"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useRef } from "react"
import {
  buildContent,
  type ComposerMedia,
} from "@/features/social-posts/lib/composer-state"
import { invalidateSocialPost } from "@/features/social-posts/lib/invalidate-social-post"
import { orpc } from "@/lib/orpc/query"
import { isClientError } from "../lib/client-error"
import {
  type GuidedFlowState,
  hasSavableContent,
  toComposerState,
  usableTime,
} from "../lib/guided-flow-state"
import { remapMediaJobContexts } from "../lib/media-job-memory"
import {
  type SavedFiles,
  savedFilesOf,
  swapSavedFiles,
} from "../lib/saved-files"
import { useAiStudioUpdate } from "./use-ai-studio-update"

/** What saving the flow's post should do: keep a draft, publish at once, or schedule. */
export type GuidedSaveMode =
  | { kind: "draft" }
  | { kind: "now" }
  | { kind: "at"; at: string; timezone: string }

/**
 * Saves the flow's post. The first save creates it with one key for the whole
 * working session, every later save updates that same post, and saves run one
 * after the other: leaving, coming back or pressing twice never makes a second
 * post. When the answer to the create was lost, the same request is sent again
 * unchanged (the server returns the post it already made) before anything is
 * updated. A draft also keeps the flow's step and choices on the server
 * (`aiStudio.guided`), so it can be resumed anywhere. Returns the post's id,
 * or `null` when there is nothing to keep yet.
 */
export const useGuidedSave = ({
  existingPostId,
  existingUpdatedAt,
  onFilesSaved,
  providerOf,
  workspaceId,
}: {
  /** A save made library files of files sent by address: the flow swaps them into its state. */
  onFilesSaved?: (saved: SavedFiles) => void
  existingPostId: string | null
  /** The server's `updatedAt` (ms) of the resumed post, as last saved by this flow. */
  existingUpdatedAt: number | null
  providerOf: (destinationId: string) => SocialProvider | undefined
  workspaceId: string
}) => {
  const queryClient = useQueryClient()
  const postId = useRef(existingPostId)
  // The version of the post this flow last saw: every update edits exactly that one.
  const lastUpdatedAt = useRef(
    existingUpdatedAt === null ? null : new Date(existingUpdatedAt),
  )
  // Whether the server holds the content the latest save sent, even when a
  // later request of that save (a publish) was refused.
  const contentHeld = useRef(false)
  const sessionKey = useRef(crypto.randomUUID())
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const create = useMutation(
    orpc.socialPostsAPIs.privateCreateSocialPostAPI.mutationOptions(),
  )
  const update = useMutation(
    orpc.socialPostsAPIs.privateUpdateSocialPostAPI.mutationOptions(),
  )
  const publishSaved = useMutation(
    orpc.socialPostsAPIs.privatePublishSocialPostAPI.mutationOptions(),
  )
  // `run` refreshes the post's queries itself once everything is written.
  const keepStudio = useAiStudioUpdate(workspaceId, { refresh: false })
  // The first create exactly as sent: the same key with another body is a 409.
  type CreateBody = Parameters<typeof create.mutateAsync>[0]
  const firstCreate = useRef<CreateBody | null>(null)

  // Files first known by address, as the library holds them after a save: the
  // next save sends the library file instead of importing the address again.
  const savedFiles = useRef(new Map<string, ComposerMedia>())
  const withSavedFiles = (state: GuidedFlowState): GuidedFlowState => ({
    ...state,
    media: swapSavedFiles(state.media, savedFiles.current),
  })

  /** Sends a create. A request the server refused (4xx) would be refused again, so it is not kept to be sent unchanged. */
  const createPost = async (body: CreateBody) => {
    firstCreate.current = body
    try {
      const created = await create.mutateAsync(body)
      firstCreate.current = null
      return created
    } catch (error) {
      if (isClientError(error)) {
        firstCreate.current = null
      }
      throw error
    }
  }

  const run = async (
    flowState: GuidedFlowState,
    mode: GuidedSaveMode,
    inProgress: boolean,
  ): Promise<string | null> => {
    contentHeld.current = false
    if (!hasSavableContent(flowState)) {
      return null
    }
    const state = withSavedFiles(flowState)
    const content = buildContent(toComposerState(state, providerOf))
    const time = usableTime(state.time)
    // `usableTime` already left only a time that can still be scheduled.
    const planned =
      mode.kind === "draft" && typeof time === "object" && time !== null
        ? time.at
        : undefined
    const when =
      mode.kind === "at"
        ? { scheduledAt: mode.at, timezone: mode.timezone }
        : {}

    // The first request is always a plain draft: it can only be refused for
    // reasons that do not depend on publishing, and the server never keeps a
    // post it then reports as failed. Scheduling is an update; posting is a
    // call of its own, so when it is refused this flow still knows the version
    // the server holds.
    let saved: Awaited<ReturnType<typeof create.mutateAsync>> | null = null
    let needsUpdate = true
    if (!postId.current && firstCreate.current) {
      saved = await createPost(firstCreate.current)
      postId.current = saved.id
      lastUpdatedAt.current = saved.updatedAt
    } else if (!postId.current) {
      saved = await createPost({
        ...content,
        idempotencyKey: sessionKey.current,
        plannedAt: mode.kind === "draft" ? planned : undefined,
        publish: "draft",
        workspaceId,
      })
      postId.current = saved.id
      lastUpdatedAt.current = saved.updatedAt
      contentHeld.current = true
      needsUpdate = mode.kind === "at"
    }
    if (needsUpdate && postId.current) {
      saved = await update.mutateAsync({
        ...content,
        ...when,
        id: postId.current,
        onlyIfUnchangedSince: lastUpdatedAt.current ?? undefined,
        plannedAt: planned,
        workspaceId,
      })
      contentHeld.current = true
      lastUpdatedAt.current = saved.updatedAt
    }
    if (mode.kind === "now" && postId.current) {
      saved = await publishSaved.mutateAsync({
        id: postId.current,
        workspaceId,
      })
    }
    if (!saved) {
      return null
    }
    lastUpdatedAt.current = saved.updatedAt
    postId.current = saved.id
    const becameLibrary = savedFilesOf(content, saved)
    for (const [address, file] of becameLibrary) {
      savedFiles.current.set(address, file)
    }
    // A job pressed with an address now finds the library file on reopen.
    remapMediaJobContexts(workspaceId, becameLibrary)
    onFilesSaved?.(becameLibrary)
    // A post that is scheduled or published loses its AI state on the server.
    if (mode.kind === "draft") {
      await keepStudio.mutateAsync({
        guided: inProgress
          ? {
              // The server's own update time: "was it changed since?" never depends on this browser's clock.
              savedAt: saved.updatedAt.getTime(),
              state: withSavedFiles(state),
            }
          : null,
        id: saved.id,
        // The composer reads the post's language from the draft, not from the flow.
        language: state.language ?? null,
        productId: state.idea?.productId ?? null,
        workspaceId,
      })
    }
    await invalidateSocialPost(queryClient, workspaceId, saved.id)
    return saved.id
  }

  /** `inProgress: false` saves a draft the flow hands over (the composer owns it): it leaves "In progress". */
  const save = (
    state: GuidedFlowState,
    mode: GuidedSaveMode,
    { inProgress = true }: { inProgress?: boolean } = {},
  ) => {
    const next = queue.current.then(() => run(state, mode, inProgress))
    queue.current = next.catch(() => null)
    return next
  }

  return {
    isSaving:
      create.isPending ||
      update.isPending ||
      publishSaved.isPending ||
      keepStudio.isPending,
    /** The server holds the content the latest save sent (its publish may still have been refused). */
    holdsContent: () => contentHeld.current,
    /** The post this flow made or resumed, once there is one. */
    postId: () => postId.current,
    /** The `updatedAt` (ms) of the post as this flow last saved or resumed it: the `savedAt` it wrote into `guided`. */
    savedAt: () => lastUpdatedAt.current?.getTime() ?? null,
    save,
  }
}
