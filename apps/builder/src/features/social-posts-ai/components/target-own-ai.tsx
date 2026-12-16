"use client"

import type { SocialProvider } from "@chatbotx.io/database/partials"
import { acceptsImages } from "@chatbotx.io/utils/post-review"
import { useTranslations } from "next-intl"
import { useRef } from "react"
import type { ComposerMedia } from "@/features/social-posts/lib/composer-state"
import { type SheetVariant, useAiSheetRun } from "../hooks/use-ai-sheet-run"
import { usePromptMedia } from "../hooks/use-prompt-media"
import { useSignedWords } from "../hooks/use-signed-words"
import type { SheetIntent } from "../lib/ai-sheet-request"
import { mediaSignature } from "../lib/media-job-memory"
import { showUndoToast } from "../lib/undo-toast"
import { AiChip } from "./ai-chip"
import { AiSheet } from "./ai-sheet"
import { ComposerAiMediaRow } from "./composer-ai-media-row"
import { useComposerMediaMaker } from "./composer-media-maker"
import { useConnectAiGate } from "./connect-ai-dialog"
import { MediaJobProgress } from "./media-job-progress"

/**
 * "Write it better" and "Change the opening" for the words a page has of its
 * own (the content box's chips, on this page's text): one AI call for this
 * page alone, applied on "Use this version", with undo.
 */
export const TargetTextAiChips = ({
  destinationId,
  disabled,
  language,
  onChange,
  provider,
  text,
  workspaceId,
}: {
  destinationId: string
  disabled: boolean
  /** The language the post is written in; `null`: the page's. */
  language: string | null
  onChange: (text: string) => void
  provider: SocialProvider
  text: string
  workspaceId: string
}) => {
  const t = useTranslations()
  const latest = useRef(text)
  latest.current = text
  const run = useAiSheetRun({
    destinationIds: [destinationId],
    language,
    providers: [provider],
    workspaceId,
  })
  const gate = useConnectAiGate(workspaceId)
  const open = (intent: SheetIntent) => gate.run(() => run.open(intent, words))
  const asked = useRef("")
  if (run.session === null) {
    asked.current = text
  }
  const { sign, words } = useSignedWords(workspaceId, text)
  const use = (variants: SheetVariant[]) => {
    const next = variants[0]?.text
    if (!next) {
      return
    }
    const before = latest.current
    onChange(sign(next))
    run.close()
    showUndoToast({
      message: t("socialPostsAi.sheet.applied"),
      onUndo: () => onChange(before),
      undoLabel: t("actions.undo"),
    })
  }
  return (
    <>
      {words && gate.isReady && !disabled ? (
        <div className="flex flex-wrap gap-2">
          <AiChip icon onClick={() => open("better")}>
            {t("socialPostsAi.chips.better")}
          </AiChip>
          <AiChip onClick={() => open("opening")}>
            {t("socialPostsAi.chips.opening")}
          </AiChip>
        </div>
      ) : null}
      {gate.dialog}
      <AiSheet
        onUse={use}
        replacesOwnText={false}
        run={run}
        stale={text !== asked.current}
        workspaceId={workspaceId}
      />
    </>
  )
}

/**
 * "Create an image" / "Create a video" for a page's own files, with the same
 * dialogs as the shared files (the AI in use, a look, hints or a whole
 * description; a slideshow or a video the AI films). Its jobs are kept under
 * a key of this page (`scope:destinationId`); a finished image joins the
 * page's files and a video replaces them, only if they did not change since
 * the press.
 */
export const TargetAiMedia = ({
  destinationId,
  disabled,
  language,
  media,
  onChange,
  provider,
  scope,
  text,
  unsaved,
  workspaceId,
}: {
  destinationId: string
  disabled: boolean
  language: string | null
  /** The page's own files. */
  media: readonly ComposerMedia[]
  onChange: (media: ComposerMedia[]) => void
  provider: SocialProvider
  /** The composer's job key (the post id, or the unsaved post's own key). */
  scope: string
  /** The words the AI draws from: this page's own, else the shared ones. */
  text: string
  unsaved: boolean
  workspaceId: string
}) => {
  const latest = useRef(media)
  latest.current = media
  const ownScope = `${scope}:${destinationId}`
  const image = usePromptMedia({
    draftJobId: null,
    language,
    media: [...media],
    // No post: the server would give the finished file to the whole post.
    postId: undefined,
    postText: text,
    scope: ownScope,
    updateMedia: (change) => onChange(change([...latest.current])),
    workspaceId,
  })
  const job = {
    creation: image.creation,
    draw: image.drawAnother,
    isBusy: image.isBusy,
  }
  const maker = useComposerMediaMaker({
    attachVideo: onChange,
    destinationId,
    images: media,
    language,
    // No post: the server would give the finished file to the whole post.
    postId: undefined,
    postText: text,
    scope: ownScope,
    signature: mediaSignature([...media]),
    unsaved,
    workspaceId,
  })
  const actions = maker.actionsFor(job)
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <ComposerAiMediaRow
          disabled={disabled}
          // An image of its own is no use to a page that takes only videos.
          media={
            actions && {
              ...actions,
              canDrawImages: actions.canDrawImages && acceptsImages(provider),
            }
          }
        />
      </div>
      <MediaJobProgress
        creation={image.creation}
        kind="image"
        onRetry={() => image.drawAnother()}
        workspaceId={workspaceId}
      />
      {maker.panelFor(job)}
    </div>
  )
}
