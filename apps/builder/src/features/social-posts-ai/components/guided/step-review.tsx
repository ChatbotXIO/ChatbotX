"use client"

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
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { isVideoOnly } from "@chatbotx.io/utils/post-review"
import { Loader2Icon } from "lucide-react"
import { useFormatter, useTimeZone, useTranslations } from "next-intl"
import { type Dispatch, useState } from "react"
import { DestinationPicker } from "@/features/social-posts/components/destination-picker"
import type { ComposerMedia } from "@/features/social-posts/lib/composer-state"
import type { PublishDestinationGroup } from "@/features/social-posts/lib/publish-destination-options"
import { flattenDestinations } from "@/features/social-posts/lib/publish-destination-options"
import type { GuidedMediaJobs } from "../../hooks/use-guided-media"
import type {
  GuidedFlowAction,
  GuidedFlowState,
} from "../../lib/guided-flow-state"
import { usableTime } from "../../lib/guided-flow-state"
import { MediaJobProgress } from "../media-job-progress"
import { FillFactDialog } from "../missing-facts"
import { NeedsInputNote } from "../needs-input-note"
import { formatSuggestedTime } from "../time-suggestion-chips"
import { GapText } from "./gap-text"
import { GroupLabel, GuidedScreen } from "./guided-screen"
import { segmentPanelId, segmentTabId } from "./segment-tabs"
import { VariantTabs } from "./variant-tabs"

/** One file, whole: the review shows what will be posted, so nothing is cut off. */
const SINGLE_MEDIA_CLASS = "max-h-72 w-full object-contain"

type Issue = { code: string; destinationId: string | null; detail: string }

/** Every shared file the post goes out with: one is shown whole, several sit in a row. */
const SharedMedia = ({ media }: { media: readonly ComposerMedia[] }) => {
  if (media.length === 0) {
    return null
  }
  const size =
    media.length === 1
      ? SINGLE_MEDIA_CLASS
      : "size-[100px] flex-none object-cover"
  return (
    <div
      className={media.length === 1 ? undefined : "flex gap-1 overflow-x-auto"}
    >
      {media.map((file) =>
        file.kind === "video" ? (
          <video
            className={cn("bg-muted", size)}
            controls
            key={file.url}
            muted
            playsInline
            preload="metadata"
            src={file.url}
          />
        ) : (
          // biome-ignore lint/performance/noImgElement: a seller's own file at an arbitrary address
          <img
            alt=""
            className={size}
            height={130}
            key={file.url}
            src={file.url}
            width={390}
          />
        ),
      )}
    </div>
  )
}

export const StepReview = ({
  dispatch,
  groups,
  header,
  isSaving,
  jobs,
  issues,
  onSaveDraft,
  onSubmit,
  state,
  workspaceId,
}: {
  dispatch: Dispatch<GuidedFlowAction>
  groups: PublishDestinationGroup[]
  header: React.ReactNode
  isSaving: boolean
  /** The flow's image and video jobs: a post is not scheduled or posted while one is still making its file. */
  jobs?: GuidedMediaJobs
  issues: readonly Issue[]
  onSaveDraft: () => void
  onSubmit: () => void
  state: GuidedFlowState
  workspaceId: string
}) => {
  const t = useTranslations()
  const format = useFormatter()
  const timezone = useTimeZone() ?? "UTC"
  const [activeProvider, setActiveProvider] = useState(
    state.variants[0]?.provider,
  )
  const [fillName, setFillName] = useState<string | null>(null)
  const [changingPages, setChangingPages] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const all = flattenDestinations(groups)
  const nameOf = (id: string | null) =>
    all.find((destination) => destination.id === id)?.name ?? ""
  // One tab per network of the chosen pages, with the words it gets: its own
  // version, else the first one (what saving gives a page without its own).
  const chosenProviders = [
    ...new Set(
      state.destinationIds.flatMap((id) => {
        const provider = all.find(
          (destination) => destination.id === id,
        )?.provider
        return provider ? [provider] : []
      }),
    ),
  ]
  const fallbackText = state.variants[0]?.text
  const previews =
    fallbackText === undefined || chosenProviders.length === 0
      ? state.variants
      : chosenProviders.map((provider) => ({
          provider,
          text:
            state.variants.find((variant) => variant.provider === provider)
              ?.text ?? fallbackText,
        }))
  const active =
    previews.find((variant) => variant.provider === activeProvider) ??
    previews[0]
  const hasVideo =
    (state.videoMedia?.length ?? 0) > 0 ||
    state.media.some((file) => file.kind === "video")
  const providerOf = (id: string | null) =>
    all.find((destination) => destination.id === id)?.provider
  // A page that takes video only and has none: the rules table says so, never a name.
  const needsVideo = (id: string | null) => {
    const provider = providerOf(id)
    return provider !== undefined && isVideoOnly(provider) && !hasVideo
  }
  const activeIsVideoOnly = active !== undefined && isVideoOnly(active.provider)
  const activeNeedsVideo = activeIsVideoOnly && !hasVideo
  // A page that takes video only shows its own video, never the shared image.
  const activeVideo = activeIsVideoOnly ? state.videoMedia?.[0] : undefined

  const todo = issues.filter((issue) => issue.code !== "missingFact")
  const count = state.missingFacts.length + todo.length
  // A chosen time that has passed is never shown as "Schedule for ...".
  const time = usableTime(state.time)
  const timeLabel =
    typeof time === "object" && time !== null
      ? formatSuggestedTime(format, new Date(time.at), timezone)
      : null
  const primaryLabel = (() => {
    if (time === "now") {
      return t("socialPostsAi.guided.step5.postNow")
    }
    return timeLabel
      ? t("socialPostsAi.draft.scheduleAt", { time: timeLabel })
      : t("socialPostsAi.guided.step5.saveDraft")
  })()
  const publishes = time === "now" || timeLabel !== null
  // The paid file is on its way: scheduling now would send the post without it.
  const waitsForMedia = publishes && (jobs?.isBusy ?? false)
  const submit = () => {
    if (publishes && state.missingFacts.length > 0) {
      setConfirming(true)
      return
    }
    onSubmit()
  }

  const selected = new Set(state.destinationIds)
  const isVideoIssue = (issue: Issue) =>
    issue.code === "channelUnsupported" && needsVideo(issue.destinationId)
  const fixFor = (issue: Issue) => {
    if (isVideoIssue(issue)) {
      return {
        label: t("socialPostsAi.guided.step5.makeVideo"),
        run: () => dispatch({ step: 3, type: "goTo" }),
      }
    }
    if (issue.code === "mediaRequired") {
      return {
        label: t("socialPostsAi.draft.mediaChoose"),
        run: () => dispatch({ step: 3, type: "goTo" }),
      }
    }
    return issue.code === "tooLong"
      ? {
          label: t("socialPostsAi.guided.step5.fixText"),
          run: () => dispatch({ step: 2, type: "goTo" }),
        }
      : null
  }
  const issueText = (issue: Issue) =>
    t(
      `socialPostsAi.guided.step5.issue.${isVideoIssue(issue) ? "videoRequired" : issue.code}`,
      {
        name: nameOf(issue.destinationId),
      },
    )

  return (
    <GuidedScreen
      footer={
        <>
          <div className="flex flex-wrap justify-end gap-2">
            {publishes ? (
              <Button
                disabled={isSaving}
                onClick={onSaveDraft}
                type="button"
                variant="outline"
              >
                {t("socialPostsAi.guided.step5.saveDraft")}
              </Button>
            ) : null}
            <Button
              aria-busy={isSaving}
              disabled={
                isSaving || waitsForMedia || state.destinationIds.length === 0
              }
              onClick={submit}
              type="button"
            >
              {isSaving ? (
                <Loader2Icon aria-hidden className="animate-spin" />
              ) : null}
              {primaryLabel}
            </Button>
          </div>
          <p className="text-center text-muted-foreground text-xs sm:order-first sm:flex-1 sm:text-start">
            {t("socialPostsAi.guided.step5.footerNote")}
          </p>
        </>
      }
      header={header}
    >
      <h2 className="pt-1 font-bold text-2xl tracking-tight">
        {t("socialPostsAi.guided.step5.title")}
      </h2>
      <VariantTabs
        active={active?.provider}
        onChange={setActiveProvider}
        scope="guided-review"
        variants={previews}
      />
      {active ? (
        <div
          aria-labelledby={segmentTabId("guided-review", active.provider)}
          className="overflow-hidden rounded-xl border bg-card"
          id={segmentPanelId("guided-review")}
          role="tabpanel"
        >
          <div className="px-3.5 py-3">
            <GapText
              disabled={isSaving}
              onFill={setFillName}
              text={active.text}
            />
          </div>
          {activeNeedsVideo ? (
            <div className="px-3.5 pb-3">
              <Button
                className="border-muted-foreground/60 bg-card text-[13px]"
                onClick={() => dispatch({ step: 3, type: "goTo" })}
                type="button"
                variant="dashed"
              >
                {t("socialPostsAi.guided.step5.renderVideo")}
              </Button>
            </div>
          ) : null}
          {activeVideo ? (
            <video
              className={cn("bg-muted", SINGLE_MEDIA_CLASS)}
              controls
              muted
              playsInline
              preload="metadata"
              src={activeVideo.url}
            />
          ) : null}
          {activeIsVideoOnly ? null : <SharedMedia media={state.media} />}
        </div>
      ) : null}
      {jobs ? (
        <>
          <MediaJobProgress
            creation={jobs.image}
            kind="image"
            onRetry={() => dispatch({ step: 3, type: "goTo" })}
            workspaceId={workspaceId}
          />
          <MediaJobProgress
            creation={jobs.video}
            kind="video"
            onRetry={() => dispatch({ step: 3, type: "goTo" })}
            workspaceId={workspaceId}
          />
          <MediaJobProgress
            creation={jobs.aiVideo}
            kind="aiVideo"
            onRetry={() => dispatch({ step: 3, type: "goTo" })}
            workspaceId={workspaceId}
          />
          <MediaJobProgress
            creation={jobs.carousel}
            kind="carousel"
            onRetry={() => dispatch({ step: 3, type: "goTo" })}
            workspaceId={workspaceId}
          />
        </>
      ) : null}
      {waitsForMedia ? (
        <NeedsInputNote>
          {t("socialPostsAi.guided.step5.waitsForMedia")}
        </NeedsInputNote>
      ) : null}
      {count > 0 ? (
        <>
          <GroupLabel>
            {t("socialPostsAi.guided.step5.todo", { count })}
          </GroupLabel>
          {state.missingFacts.map((name) => (
            <NeedsInputNote
              action={{
                label: t("socialPostsAi.draft.fill"),
                onClick: () => setFillName(name),
              }}
              key={name}
            >
              {t("socialPostsAi.guided.step5.issue.missingFact", { name })}
            </NeedsInputNote>
          ))}
          {todo.map((issue) => {
            const fix = fixFor(issue)
            return (
              <NeedsInputNote
                action={
                  fix ? { label: fix.label, onClick: fix.run } : undefined
                }
                key={`${issue.code}-${issue.destinationId}-${issue.detail}`}
              >
                {issueText(issue)}
              </NeedsInputNote>
            )
          })}
        </>
      ) : null}
      <div className="divide-y rounded-xl border bg-card px-3.5">
        <div className="flex min-h-8 pointer-coarse:min-h-11 items-center justify-between gap-2 py-2 text-sm">
          <span className="min-w-0">
            <span className="text-muted-foreground">
              {t("socialPostsAi.guided.step5.postTo")}
            </span>
            {" · "}
            {state.destinationIds.map(nameOf).join(", ")}
          </span>
          <Button
            className="h-auto min-h-8 pointer-coarse:min-h-11 shrink-0 p-0 font-semibold"
            onClick={() => setChangingPages((value) => !value)}
            type="button"
            variant="link"
          >
            {t("socialPostsAi.guided.step5.change")}
          </Button>
        </div>
        <div className="flex min-h-8 pointer-coarse:min-h-11 items-center justify-between gap-2 py-2 text-sm">
          <span>
            <span className="text-muted-foreground">
              {t("socialPostsAi.guided.step5.when")}
            </span>
            {" · "}
            {(() => {
              if (time === "now") {
                return t("socialPostsAi.guided.step5.postNow")
              }
              return timeLabel ?? t("socialPostsAi.guided.step4.later")
            })()}
          </span>
          <Button
            className="h-auto min-h-8 pointer-coarse:min-h-11 shrink-0 p-0 font-semibold"
            onClick={() => dispatch({ step: 4, type: "goTo" })}
            type="button"
            variant="link"
          >
            {t("socialPostsAi.guided.step5.change")}
          </Button>
        </div>
      </div>
      {changingPages ? (
        <DestinationPicker
          disabled={isSaving}
          groups={groups}
          onToggle={(id) =>
            dispatch({
              destinationIds: selected.has(id)
                ? state.destinationIds.filter((item) => item !== id)
                : [...state.destinationIds, id],
              type: "setDestinations",
            })
          }
          scrollRows
          selectedIds={selected}
          workspaceId={workspaceId}
        />
      ) : null}
      <FillFactDialog
        name={fillName}
        onApply={(name, value) => {
          dispatch({ name, type: "fillFact", value })
          setFillName(null)
        }}
        onClose={() => setFillName(null)}
      />
      <AlertDialog onOpenChange={setConfirming} open={confirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("socialPostsAi.draft.scheduleMissingTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("socialPostsAi.draft.scheduleMissingBody", {
                names: state.missingFacts.join(", "),
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("actions.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirming(false)
                onSubmit()
              }}
            >
              {t("socialPostsAi.draft.scheduleAnyway")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </GuidedScreen>
  )
}
