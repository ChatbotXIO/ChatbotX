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
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { type ReactNode, useId, useState } from "react"
import { MediaLibraryTrigger } from "@/features/media-library/components/media-library-trigger"
import { PostThumbnail } from "@/features/post-analytics/components/post-thumbnail"
import {
  type ComposerMedia,
  fromLibraryFile,
} from "@/features/social-posts/lib/composer-state"
import { optionChipClass } from "@/features/social-posts/lib/segment-styles"
import type { AiVideoPrompt } from "../../hooks/use-ai-video-prompt"
import {
  type MediaCreation,
  READ_FAILED_CODE,
} from "../../hooks/use-media-creation"
import {
  aiSettingsPath,
  seedanceIntegrationPath,
} from "../../lib/integrations-path"
import type { MediaCreationRequest } from "../../lib/media-job-memory"
import type { getStatusResource } from "../../schema"
import { AiChip } from "../ai-chip"
import { AiFailureAlert } from "../ai-failure-alert"
import { AiInUseLine } from "../ai-in-use-line"
import { MediaJobProgress } from "../media-job-progress"
import { NeedsInputNote } from "../needs-input-note"
import { GroupLabel } from "./guided-screen"
import { RenderFooter } from "./render-footer"

/** What `getStatus` says about AI video: the connected model and what it allows. */
export type AiVideoStatus = ReturnType<
  typeof getStatusResource.parse
>["ai"]["aiVideo"]

/** The words for why AI video cannot be made now, by the status's `reasonCode` (the model is unknown when there is none). */
const unavailableKey = {
  model: "socialPostsAi.aiVideo.unavailableModel",
  notConnected: "socialPostsAi.aiVideo.unavailableModel",
  off: "socialPostsAi.aiVideo.off",
  unavailable: "socialPostsAi.aiVideo.unavailable",
} as const

const DEFAULT_SECONDS = 5
const DEFAULT_RATIO = "9:16"

/**
 * The AI-filmed video of step 3 (Seedance, charged to the seller's own
 * account). The shot description is written by the AI and edited by the seller;
 * the start picture, the lengths and the frames come from `getStatus`, never
 * from this file. Nothing is sent until the seller agrees in the confirmation:
 * only that agreement calls `onCreate`, which carries `confirmedCost: true`.
 * A failure says whether a charge may have happened, and trying again asks for
 * the agreement again, because filming again is charged again.
 */
export const StepAiVideo = ({
  aiVideo,
  creation,
  onCreate,
  otherBusy,
  own,
  postText,
  prompt,
  startCandidates,
  workspaceId,
}: {
  aiVideo: AiVideoStatus
  creation: MediaCreation
  onCreate: (
    request: Extract<MediaCreationRequest, { kind: "aiVideo" }>,
  ) => void
  /** Another paid image or video is being made: one at a time, so this waits. */
  otherBusy: boolean
  /** The seller's own video (the files and the upload), under the button. */
  own?: ReactNode
  postText: string
  /** The shot description, owned by the flow. */
  prompt: AiVideoPrompt
  /** The post's pictures, then the product's: a library file is sent by id, a picture known only by address by that address. */
  startCandidates: readonly ComposerMedia[]
  workspaceId: string
}) => {
  const t = useTranslations()
  const [confirming, setConfirming] = useState(false)
  const durationLabelId = useId()
  // Until the seller chooses, the first picture of the post that can start a video.
  const [picked, setPicked] = useState<ComposerMedia | null | undefined>()
  const [pickedSeconds, setPickedSeconds] = useState<number | null>(null)
  const [pickedRatio, setPickedRatio] = useState<string | null>(null)
  // A video starts from ONE picture or follows reference images, never both.
  const [referenceMode, setReferenceMode] = useState(false)
  const [pickedReferences, setPickedReferences] = useState<
    ComposerMedia[] | undefined
  >()
  const modeLabelId = useId()
  const [pickedResolution, setPickedResolution] = useState<string | null>(null)
  const [pickedWatermark, setPickedWatermark] = useState<boolean | null>(null)
  const resolutionLabelId = useId()
  const { model } = aiVideo
  const ready = aiVideo.connected && aiVideo.canMake && model !== null
  // Pictures whose address no longer loads (a catalog's links expire): never
  // a start or a reference, since the provider could not read them either.
  const [brokenUrls, setBrokenUrls] = useState<ReadonlySet<string>>(
    () => new Set(),
  )
  const markBroken = (file: ComposerMedia) =>
    setBrokenUrls((current) => new Set([...current, file.url]))
  // A picture the seller picks again gets another chance to load.
  const pick = (file: ComposerMedia) => {
    setBrokenUrls((current) => {
      const next = new Set(current)
      next.delete(file.url)
      return next
    })
    return file
  }
  const pictures = startCandidates.filter(
    (file) => file.kind === "image" && !brokenUrls.has(file.url),
  )
  const candidate = picked === undefined ? pictures[0] : picked
  const chosenStart =
    candidate && !brokenUrls.has(candidate.url) ? candidate : null
  const start = referenceMode ? null : chosenStart
  const hasStart = start !== null

  const progress = (
    <MediaJobProgress
      creation={creation}
      kind="aiVideo"
      // Reading the job again is free; only a new film is paid, and asks first.
      onRetry={
        creation.errorCode === READ_FAILED_CODE
          ? creation.reread
          : () => setConfirming(true)
      }
      workspaceId={workspaceId}
    />
  )
  // A running job stays visible, and can be stopped, whatever the status says now.
  if (!aiVideo.connected) {
    return (
      <>
        <NeedsInputNote
          trailing={
            <Link
              className={buttonVariants({
                size: "sm",
                variant: "outline",
              })}
              href={aiSettingsPath(workspaceId)}
            >
              {t("socialPostsAi.aiVideo.connectLink")}
            </Link>
          }
        >
          {t("socialPostsAi.aiVideo.connect")}
        </NeedsInputNote>
        {progress}
        {own}
      </>
    )
  }
  if (!(ready && model)) {
    return (
      <>
        <NeedsInputNote
          trailing={
            <Link
              className={buttonVariants({
                size: "sm",
                variant: "outline",
              })}
              href={seedanceIntegrationPath(workspaceId)}
            >
              {t("socialPostsAi.aiVideo.changeAi")}
            </Link>
          }
        >
          {t(
            unavailableKey[
              model ? (aiVideo.reasonCode ?? "unavailable") : "model"
            ],
          )}
        </NeedsInputNote>
        {progress}
        {own}
      </>
    )
  }

  const choices = model.secondsChoices
  const defaultSeconds = choices.includes(DEFAULT_SECONDS)
    ? DEFAULT_SECONDS
    : (choices[0] ?? model.minSeconds)
  const seconds =
    pickedSeconds !== null && choices.includes(pickedSeconds)
      ? pickedSeconds
      : defaultSeconds
  const fallbackRatio = model.ratios.includes(DEFAULT_RATIO)
    ? DEFAULT_RATIO
    : (model.ratios[0] ?? DEFAULT_RATIO)
  const ratio =
    pickedRatio !== null && model.ratios.includes(pickedRatio)
      ? pickedRatio
      : fallbackRatio
  // Prefilled from the server's defaults; a choice the model does not offer falls back to them.
  const resolution =
    model.resolutions.find((choice) => choice === pickedResolution) ??
    model.defaultResolution
  const watermark = pickedWatermark ?? model.defaultWatermark
  // Until the seller chooses, the post's and the product's pictures, as many as the model takes.
  const references = (pickedReferences ?? pictures)
    .filter((file) => !brokenUrls.has(file.url))
    .slice(0, model.maxReferenceImages)
  const busy = creation.isRunning
  const text = prompt.prompt.trim()
  const askPrompt = () =>
    prompt.ask({
      // The start photo sets the frame.
      aspect: hasStart ? undefined : ratio,
      hasStartImage: hasStart,
      text: postText,
    })
  const disabled =
    busy ||
    otherBusy ||
    prompt.isPending ||
    text === "" ||
    (referenceMode && references.length === 0)
  const duration = t("socialPostsAi.aiVideo.seconds", { count: seconds })
  const agree = () => {
    setConfirming(false)
    onCreate({
      aspect: ratio,
      audio: model.audio,
      confirmedCost: true,
      kind: "aiVideo",
      prompt: text,
      resolution,
      seconds,
      startMediaFileId: start?.id ?? null,
      watermark,
      ...(start && !start.id ? { startImageUrl: start.url } : {}),
      ...(referenceMode && references.length > 0
        ? {
            referenceImageUrls: references.flatMap((file) =>
              file.id ? [] : [file.url],
            ),
            referenceMediaFileIds: references.flatMap((file) =>
              file.id ? [file.id] : [],
            ),
          }
        : {}),
    })
  }

  return (
    // Two columns on a wide screen, so the step fits without scrolling: what
    // is filmed on the left, how long, how sharp and the button on the right.
    <div className="grid items-start gap-x-6 gap-y-3 lg:grid-cols-2">
      <div className="min-w-0 space-y-3">
        <AiInUseLine task="video" workspaceId={workspaceId} />
        <GroupLabel>{t("socialPostsAi.aiVideo.promptLabel")}</GroupLabel>
        {prompt.error ? (
          <AiFailureAlert
            error={prompt.error}
            onRetry={() => askPrompt()}
            workspaceId={workspaceId}
          />
        ) : null}
        {prompt.prompt === "" && !prompt.isPending && !prompt.error ? (
          // Writing it is a paid call: only the seller's press asks.
          <AiChip
            disabled={postText.trim() === ""}
            icon
            onClick={() => askPrompt()}
          >
            {t("socialPostsAi.aiVideo.writePrompt")}
          </AiChip>
        ) : null}
        {prompt.isPending ? (
          <div aria-busy className="space-y-2">
            <p className="font-semibold text-[13px]" role="status">
              {t("socialPostsAi.aiVideo.promptWriting")}
            </p>
            <Skeleton className="h-24 rounded-xl" />
          </div>
        ) : (
          <Textarea
            aria-label={t("socialPostsAi.aiVideo.promptAria")}
            className="min-h-24 rounded-xl bg-card text-[15px] leading-normal"
            disabled={busy}
            onChange={(event) => prompt.edit(event.target.value)}
            value={prompt.prompt}
          />
        )}
        <GroupLabel id={modeLabelId}>
          {t("socialPostsAi.aiVideo.frameModeLabel")}
        </GroupLabel>
        <fieldset
          aria-labelledby={modeLabelId}
          className="flex flex-wrap items-center gap-2"
        >
          <button
            aria-pressed={!referenceMode}
            className={optionChipClass(!referenceMode)}
            onClick={() => setReferenceMode(false)}
            type="button"
          >
            {t("socialPostsAi.aiVideo.modeStart")}
          </button>
          <button
            aria-pressed={referenceMode}
            className={optionChipClass(referenceMode)}
            onClick={() => setReferenceMode(true)}
            type="button"
          >
            {t("socialPostsAi.aiVideo.modeReference")}
          </button>
        </fieldset>
        {referenceMode ? (
          <div className="space-y-2 rounded-xl border bg-card px-3.5 py-3">
            <p className="text-[13px] text-muted-foreground">
              {t("socialPostsAi.aiVideo.referenceHint")}
            </p>
            <ul className="flex flex-wrap gap-2">
              {references.map((file) => (
                <li className="relative" key={file.id ?? file.url}>
                  <PostThumbnail
                    className="size-16 rounded-lg"
                    height={64}
                    onError={() => markBroken(file)}
                    src={file.url}
                    width={64}
                  />
                  <Button
                    aria-label={t("socialPostsAi.aiVideo.referenceRemove")}
                    className="absolute -top-2 -right-2 size-6 rounded-full p-0"
                    disabled={busy}
                    onClick={() =>
                      setPickedReferences(
                        references.filter((other) => other !== file),
                      )
                    }
                    type="button"
                    variant="secondary"
                  >
                    ×
                  </Button>
                </li>
              ))}
            </ul>
            <div className="flex items-center justify-between gap-3">
              <span className="text-[13px] text-muted-foreground">
                {t("socialPostsAi.aiVideo.referenceCount", {
                  count: references.length,
                  max: model.maxReferenceImages,
                })}
              </span>
              {references.length < model.maxReferenceImages ? (
                <MediaLibraryTrigger
                  fileType="image"
                  onSelect={(file) =>
                    setPickedReferences([
                      ...references,
                      pick(fromLibraryFile(file)),
                    ])
                  }
                  workspaceId={workspaceId}
                >
                  <Button
                    className="h-auto min-h-8 pointer-coarse:min-h-11 p-0 font-semibold text-[13px]"
                    disabled={busy}
                    type="button"
                    variant="link"
                  >
                    {t("socialPostsAi.aiVideo.referenceAdd")}
                  </Button>
                </MediaLibraryTrigger>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-3 rounded-xl border bg-card px-3.5 py-3">
            {start ? (
              <PostThumbnail
                className="size-16 rounded-lg"
                height={64}
                onError={() => markBroken(start)}
                src={start.url}
                width={64}
              />
            ) : null}
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-[15px] leading-snug">
                {start
                  ? t("socialPostsAi.aiVideo.startTitle")
                  : t("socialPostsAi.aiVideo.startNone")}
              </p>
              <p className="text-[13px] text-muted-foreground">
                {start
                  ? t("socialPostsAi.aiVideo.startHint")
                  : t("socialPostsAi.aiVideo.startNoneHint")}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end">
              <MediaLibraryTrigger
                fileType="image"
                onSelect={(file) => setPicked(pick(fromLibraryFile(file)))}
                workspaceId={workspaceId}
              >
                <Button
                  className="h-auto min-h-8 pointer-coarse:min-h-11 p-0 font-semibold text-[13px]"
                  disabled={busy}
                  type="button"
                  variant="link"
                >
                  {start
                    ? t("socialPostsAi.aiVideo.startChange")
                    : t("socialPostsAi.aiVideo.startChoose")}
                </Button>
              </MediaLibraryTrigger>
              {start ? (
                <Button
                  className="h-auto min-h-8 pointer-coarse:min-h-11 p-0 font-semibold text-[13px] text-muted-foreground"
                  disabled={busy}
                  onClick={() => setPicked(null)}
                  type="button"
                  variant="link"
                >
                  {t("socialPostsAi.aiVideo.startRemove")}
                </Button>
              ) : null}
            </div>
          </div>
        )}
      </div>
      <div className="min-w-0 space-y-3">
        <GroupLabel id={durationLabelId}>
          {t("socialPostsAi.aiVideo.durationLabel")}
        </GroupLabel>
        <fieldset
          aria-labelledby={durationLabelId}
          className="flex flex-wrap items-center gap-2"
        >
          {choices.map((choice) => (
            <button
              aria-pressed={choice === seconds}
              className={optionChipClass(choice === seconds)}
              key={choice}
              onClick={() => setPickedSeconds(choice)}
              type="button"
            >
              {t("socialPostsAi.aiVideo.seconds", { count: choice })}
            </button>
          ))}
          {start ? (
            <span className="text-[13px] text-muted-foreground">
              {t("socialPostsAi.aiVideo.frameFollows")}
            </span>
          ) : null}
        </fieldset>
        {start ? null : (
          <fieldset
            aria-label={t("socialPostsAi.aiVideo.ratioLabel")}
            className="flex flex-wrap items-center gap-2"
          >
            {model.ratios.map((choice) => (
              <button
                aria-pressed={choice === ratio}
                className={optionChipClass(choice === ratio)}
                key={choice}
                onClick={() => setPickedRatio(choice)}
                type="button"
              >
                {choice}
              </button>
            ))}
          </fieldset>
        )}
        <GroupLabel id={resolutionLabelId}>
          {t("socialPostsAi.aiVideo.resolutionLabel")}
        </GroupLabel>
        <fieldset
          aria-labelledby={resolutionLabelId}
          className="flex flex-wrap items-center gap-2"
        >
          {model.resolutions.map((choice) => (
            <button
              aria-pressed={choice === resolution}
              className={optionChipClass(choice === resolution)}
              key={choice}
              onClick={() => setPickedResolution(choice)}
              type="button"
            >
              {choice}
            </button>
          ))}
        </fieldset>
        <p className="text-[13px] text-muted-foreground">
          {t("socialPostsAi.aiVideo.resolutionHint")}
        </p>
        {model.watermark ? (
          <div className="flex min-h-8 pointer-coarse:min-h-11 items-center justify-between gap-3 text-[15px]">
            {t("socialPostsAi.aiVideo.watermarkLabel")}
            <Switch
              aria-label={t("socialPostsAi.aiVideo.watermarkLabel")}
              checked={watermark}
              disabled={busy}
              onCheckedChange={setPickedWatermark}
            />
          </div>
        ) : null}
        <NeedsInputNote>
          {model.audio
            ? t("socialPostsAi.aiVideo.costNoteSound")
            : t("socialPostsAi.aiVideo.costNote")}
        </NeedsInputNote>
        {progress}
        <RenderFooter
          busy={busy}
          disabled={disabled}
          label={t("socialPostsAi.aiVideo.create", { duration })}
          onClick={() => setConfirming(true)}
          otherBusy={otherBusy}
        />
        {own}
      </div>
      <AlertDialog onOpenChange={setConfirming} open={confirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("socialPostsAi.aiVideo.confirmTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("socialPostsAi.aiVideo.confirmBody")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              {t("socialPostsAi.aiVideo.confirmKeep")}
            </AlertDialogCancel>
            <Button disabled={disabled} onClick={agree} type="button">
              {t("socialPostsAi.aiVideo.confirmGo")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
