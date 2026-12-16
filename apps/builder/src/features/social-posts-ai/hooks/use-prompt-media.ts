"use client"

import { useRef } from "react"
import {
  type ComposerMedia,
  fromLibraryFile,
  type LibraryFile,
} from "@/features/social-posts/lib/composer-state"
import { type ImageDrawOptions, mediaSignature } from "../lib/media-job-memory"
import { INITIAL_CONTEXT, useMediaCreation } from "./use-media-creation"

export type PromptMediaView =
  | { kind: "none" }
  | { kind: "preparing"; percent: number | null }
  | { kind: "drawn" }
  | { kind: "failed" }

/**
 * The image of a post made from one sentence, on the one image-job hook
 * (`useMediaCreation`) every AI image of the composer uses, starting from the
 * draft's own job (`draftJobId`).
 * - The draft's file is adopted into an empty composer (the server attached it
 *   to the draft only when the seller had picked none).
 * - A new job from "Draw another image" or "Try again" replaces the AI's
 *   earlier image, but only if the files are still the ones the seller saw
 *   when they pressed; a seller who changed them meanwhile keeps their choice
 *   and the new image waits in the library.
 * - A job that is ready with no file keeps what is there and says so.
 * `updateMedia` changes the composer's files without touching its text.
 */
export const usePromptMedia = (props: {
  draftJobId: string | null
  /** The language the post is written in; `null`: the page's. */
  language: string | null
  media: readonly ComposerMedia[]
  postText: string
  /** The saved draft the finished image may be attached to on the server, even after the seller leaves. */
  postId?: string
  /** Where this post's image job is remembered: its id, or a key of its own while it is not saved. */
  scope?: string
  updateMedia: (change: (media: ComposerMedia[]) => ComposerMedia[]) => void
  workspaceId: string
}) => {
  const latest = useRef(props)
  latest.current = props
  // "Use my photo" and "Draw another" replace only the pictures the server
  // labels as made by AI, never a video: that one was filmed and paid for.
  const isAi = (item: ComposerMedia) =>
    item.kind === "image" && item.aiGenerated === true

  const creation = useMediaCreation({
    initialJobId: props.draftJobId,
    kind: "image",
    language: props.language,
    postId: props.postId,
    onReady: (files, { context }) => {
      const made = files.slice(0, 1)
      const current = latest.current.media
      if (context === INITIAL_CONTEXT) {
        if (current.length === 0) {
          latest.current.updateMedia(() => made)
        }
        return
      }
      if (mediaSignature(current) === context) {
        latest.current.updateMedia((items) => [
          ...items.filter((item) => !isAi(item)),
          ...made,
        ])
      }
    },
    scope: props.scope ?? props.postId ?? "prompt",
    workspaceId: props.workspaceId,
  })

  /** `options`: the seller's style, hints or whole description, from the image dialog. */
  const drawAnother = (options?: ImageDrawOptions) =>
    creation.start(
      {
        aspect: "1:1",
        ...(props.postId ? { attachToSocialPostId: props.postId } : {}),
        kind: "image",
        text: props.postText.trim(),
        ...options,
      },
      mediaSignature(props.media),
    )

  const view = ((): PromptMediaView => {
    if (creation.phase === "starting") {
      return { kind: "preparing", percent: null }
    }
    if (creation.phase === "failed") {
      return { kind: "failed" }
    }
    if (creation.phase === "working") {
      const { progress } = creation
      return {
        kind: "preparing",
        percent:
          progress && progress.total > 0
            ? Math.round((progress.done / progress.total) * 100)
            : null,
      }
    }
    return props.media.some(isAi) ? { kind: "drawn" } : { kind: "none" }
  })()

  /** Swaps the AI's image for one of the seller's own, from the media library. */
  const chooseOwn = (file: LibraryFile) =>
    props.updateMedia((current) => [
      ...current.filter((item) => !isAi(item)),
      fromLibraryFile(file),
    ])
  return {
    chooseOwn,
    creation,
    drawAnother,
    isBusy: creation.isRunning,
    isDrawing: creation.phase === "starting",
    view,
  }
}
