"use client"

import type { SocialProvider } from "@chatbotx.io/database/partials"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { useFormatter, useTranslations } from "next-intl"
import { type ReactNode, useCallback, useState } from "react"
import { instantToWallClock } from "@/components/calendar/calendar-grid"
import type {
  ComposerIssue,
  ComposerPost,
  ComposerState,
} from "@/features/social-posts/lib/composer-state"
import { usePromptMedia } from "../hooks/use-prompt-media"
import { useRewriteDraft } from "../hooks/use-rewrite-draft"
import { fillMissingFact, missingFactsOf } from "../lib/prompt-draft"
import { MediaPendingBlock } from "./media-pending-block"
import { FillFactDialog, MissingFactChips } from "./missing-facts"
import { NeedsInputNote } from "./needs-input-note"
import { PromptDraftBanner } from "./prompt-draft-banner"
import {
  formatSuggestedTime,
  TimeSuggestionChips,
} from "./time-suggestion-chips"

const PROMPT_TIME_CHIPS = 2

/** The pieces the composer places in its own layout. All of them are empty for a post that was not written from the Posts page box. */
export type PromptDraftParts = {
  /** The seller's own wording is about to be scheduled with gaps: run `submit` only after asking. */
  askBeforeSchedule: (submit: () => void) => void
  banner: ReactNode
  /** Missing-fact buttons and the image block, under the text. */
  blocks: ReactNode
  /** Draws an image for the post with AI (the one image job of the composer). */
  drawImage: () => void
  /** "Fill in" for the first `[NAME]` gap; `null` when there is none. */
  fillAction: { label: string; onClick: () => void } | null
  footerNote: ReactNode
  /** An image is being made: the other paid media waits. */
  isImageBusy: boolean
  /** The primary button's label when a time is chosen; `null` keeps the composer's own. */
  scheduleLabel: string | null
  timeChips: ReactNode
  /** True when the post was written from the Posts page box. */
  isPromptDraft: boolean
}

/**
 * Everything the composer adds for a post written from one sentence: the
 * banner and "Rewrite", the missing facts, the image being drawn, the posting
 * time and the two confirmations. The composer renders the parts where its
 * layout wants them; nothing here changes how a hand-written post works.
 */
export const PromptDraftSection = ({
  aiFilled,
  apply,
  children,
  destinationName,
  isRepeating,
  issues,
  isTimeMode,
  language,
  locked,
  mediaScope,
  onPickOwnTime,
  providerOf,
  scheduleInstant,
  setScheduleAt,
  socialPost,
  state,
  timezone,
  updateState,
  workspaceId,
}: {
  /**
   * The text was filled by the idea cards of the empty editor: its `[NAME]`
   * gaps get the same chips, footer and question as a post written from the
   * box. A hand-written post with brackets does not.
   */
  aiFilled: boolean
  /** Replaces the whole state (a rewrite and its undo). */
  apply: (next: ComposerState) => void
  children: (parts: PromptDraftParts) => ReactNode
  destinationName: (destinationId: string) => string
  isRepeating: boolean
  issues: readonly ComposerIssue[]
  locked: boolean
  /** Where this post's image job is remembered while it is not saved (its own key). */
  mediaScope?: string
  /** Only a post scheduled at a time reads "Schedule for <time>". */
  isTimeMode: boolean
  /** The language the post is written in; `null`: the page's. */
  language: string | null
  /** "Pick my own": hands over to the composer's own time picker. */
  onPickOwnTime: () => void
  providerOf: (destinationId: string) => SocialProvider | undefined
  scheduleInstant: Date | undefined
  setScheduleAt: (wallClock: Date) => void
  socialPost: Pick<ComposerPost, "aiStudio" | "id" | "status"> | undefined
  state: ComposerState
  timezone: string
  /** Changes the state from the latest one (filling a fact, swapping the image). */
  updateState: (change: (current: ComposerState) => ComposerState) => void
  workspaceId: string
}) => {
  const t = useTranslations()
  const format = useFormatter()
  const socialPostId = socialPost?.id
  const isDraft = socialPost?.status === "draft"
  // The draft's sentence and image job, kept by the server (`aiStudio`), read
  // once: it is cleared there when the post is scheduled or published, and the
  // job's id when the job ends (`useMediaCreation`).
  const [fromPrompt] = useState(() => {
    const prompt = isDraft ? socialPost?.aiStudio?.prompt : undefined
    return prompt === undefined ? null : { prompt }
  })
  const [draftJobId] = useState(
    () => (isDraft ? socialPost?.aiStudio?.mediaJobId : undefined) ?? null,
  )

  const [fillName, setFillName] = useState<string | null>(null)
  const [pendingSchedule, setPendingSchedule] = useState<(() => void) | null>(
    null,
  )
  const rewrite = useRewriteDraft({
    apply,
    language,
    providerOf,
    state,
    workspaceId,
  })
  const media = usePromptMedia({
    draftJobId,
    language,
    media: state.media,
    postId: isDraft ? socialPostId : undefined,
    postText: state.text || (state.targets[0]?.text ?? ""),
    scope: socialPostId ?? mediaScope,
    updateMedia: (change) =>
      updateState((current) => ({ ...current, media: change(current.media) })),
    workspaceId,
  })
  const missingFacts = fromPrompt || aiFilled ? missingFactsOf(state) : []
  const pickTime = useCallback(
    (instant: Date) => setScheduleAt(instantToWallClock(instant, timezone)),
    [setScheduleAt, timezone],
  )

  const factChips = (
    <MissingFactChips
      disabled={locked}
      names={missingFacts}
      onSelect={setFillName}
    />
  )
  const fillAction =
    missingFacts.length > 0
      ? {
          label: t("socialPostsAi.draft.fill"),
          onClick: () => setFillName(missingFacts[0] ?? null),
        }
      : null
  const gaps = {
    askBeforeSchedule: (submit: () => void) =>
      missingFacts.length > 0 ? setPendingSchedule(() => submit) : submit(),
    fillAction,
    footerNote: fillAction ? (
      <div className="w-full">
        <NeedsInputNote action={fillAction}>
          {t("socialPostsAi.draft.missingFooter", {
            count: missingFacts.length,
            names: missingFacts.join(", "),
          })}
        </NeedsInputNote>
      </div>
    ) : null,
  }

  const mediaBlock = (
    <MediaPendingBlock
      blockedNames={issues.flatMap((issue) =>
        issue.code === "mediaTooFew"
          ? [destinationName(issue.destinationId)]
          : [],
      )}
      creation={media.creation}
      disabled={locked}
      onChooseOwn={media.chooseOwn}
      onDrawAnother={media.drawAnother}
      view={media.view}
      workspaceId={workspaceId}
    />
  )
  const imageParts = {
    drawImage: media.drawAnother,
    isImageBusy: media.isBusy,
  }
  const promptParts: PromptDraftParts = {
    ...gaps,
    ...imageParts,
    banner: fromPrompt ? (
      <PromptDraftBanner
        disabled={locked}
        isRewriting={rewrite.isRewriting}
        onRewrite={rewrite.request}
        prompt={fromPrompt.prompt}
      />
    ) : null,
    blocks: (
      <>
        {factChips}
        {mediaBlock}
      </>
    ),
    isPromptDraft: true,
    scheduleLabel:
      isTimeMode && scheduleInstant
        ? t("socialPostsAi.draft.scheduleAt", {
            time: formatSuggestedTime(format, scheduleInstant, timezone),
          })
        : null,
    timeChips: isRepeating ? null : (
      <TimeSuggestionChips
        autoPick
        destinationId={state.targets[0]?.destinationId}
        disabled={locked}
        limit={PROMPT_TIME_CHIPS}
        onPick={pickTime}
        onPickOwn={onPickOwnTime}
        scheduleInstant={scheduleInstant}
        timezone={timezone}
        workspaceId={workspaceId}
      />
    ),
  }
  const parts: PromptDraftParts = fromPrompt
    ? promptParts
    : {
        ...gaps,
        banner: null,
        ...imageParts,
        blocks: (
          <>
            {aiFilled ? factChips : null}
            {mediaBlock}
          </>
        ),
        isPromptDraft: false,
        scheduleLabel: null,
        timeChips: null,
      }

  return (
    <>
      {children(parts)}
      <FillFactDialog
        name={fillName}
        onApply={(name, value) => {
          updateState((current) => fillMissingFact(current, name, value))
          setFillName(null)
        }}
        onClose={() => setFillName(null)}
      />
      <AlertDialog
        onOpenChange={(open) => {
          if (!open) {
            rewrite.cancel()
          }
        }}
        open={rewrite.confirming}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("socialPostsAi.draft.rewriteConfirmTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("socialPostsAi.draft.rewriteConfirmBody")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("actions.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={rewrite.confirm}>
              {t("socialPostsAi.draft.rewrite")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        onOpenChange={(open) => {
          if (!open) {
            setPendingSchedule(null)
          }
        }}
        open={pendingSchedule !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("socialPostsAi.draft.scheduleMissingTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("socialPostsAi.draft.scheduleMissingBody", {
                names: missingFacts.join(", "),
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("actions.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const submit = pendingSchedule
                setPendingSchedule(null)
                submit?.()
              }}
            >
              {t("socialPostsAi.draft.scheduleAnyway")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
