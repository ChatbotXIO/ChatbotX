"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useTranslations } from "next-intl"
import { type ReactNode, useState } from "react"
import type { MediaCreation } from "../../hooks/use-media-creation"
import type { MediaCreationRequest } from "../../lib/media-job-memory"
import {
  areScenesValid,
  sceneRequestOf,
  type VideoScene,
} from "../../lib/video-scenes"
import { ChoiceCard } from "../choice-card"
import { MediaJobProgress } from "../media-job-progress"
import { voiceLabel } from "../task-labels"
import { VideoScenesEditor } from "../video-scenes-editor"
import { type PickedVoice, VoiceChoice } from "../voice-choice"
import { RenderFooter } from "./render-footer"
import { StepAiVideo } from "./step-ai-video"
import {
  DEFAULT_VIDEO_FORMAT,
  VideoFormatOptions,
} from "./video-format-options"

/** Everything the AI-filmed way needs, when the workspace's status offers it. */
export type StepVideoAi = Omit<
  React.ComponentProps<typeof StepAiVideo>,
  "own" | "workspaceId"
>

/**
 * What the seller chose for the video: voice-over on or off, the voice and the
 * format. Kept by the screen, so it survives leaving the Video tab.
 */
export const useVideoChoices = () => {
  const [voice, setVoice] = useState(true)
  // The voice picked for this video; until one is, the workspace's saved voice.
  const [pickedVoice, setPickedVoice] = useState<PickedVoice | null>(null)
  const [format, setFormat] = useState(DEFAULT_VIDEO_FORMAT)
  return {
    format,
    pickedVoice,
    setFormat,
    setPickedVoice,
    setVoice,
    voice,
  }
}

export type VideoChoices = ReturnType<typeof useVideoChoices>

/**
 * Making a slideshow video from the post's words: the scenes, the voice-over
 * switch, one "Render video" press and the progress. Used by step 3 of the
 * guided flow and by the composer's dialog, so both behave the same.
 * Nothing starts until the button is pressed. A scene with a picture of the
 * post costs nothing; a scene with none gets one drawn by the image AI, which
 * the button says, and the button waits when no image AI is connected.
 */
export const StepVideo = ({
  aiFilmed,
  canDraw,
  canMakeVideo,
  canSpeak,
  choices,
  creation,
  destinationId,
  language,
  maxScenes,
  onRender,
  otherBusy = false,
  onScenesChange,
  own,
  savedVoice,
  savedVoiceName,
  voiceCreditsPerCall: price,
  scenes,
  workspaceId,
}: {
  /** The AI-filmed way (Seedance); absent where only the slideshow is offered. */
  aiFilmed?: StepVideoAi
  canDraw: boolean
  canMakeVideo: boolean
  canSpeak: boolean
  choices: VideoChoices
  /** The video job, owned by the screen so it outlives this panel. */
  creation: MediaCreation
  /** The first destination of the post: its page's language picks the voices. */
  destinationId?: string
  /** The language the post is written in; `null`: the page's. It picks the voices. */
  language: string | null
  /** The server's most scenes (`getStatus` `limits.maxScenes`). */
  maxScenes: number
  /** Another paid image or video is being made: one at a time, so this waits. */
  otherBusy?: boolean
  /** Starts the job; the screen adds what only it knows (the post to attach to, the media it saw). */
  onRender: (request: Extract<MediaCreationRequest, { kind: "video" }>) => void
  onScenesChange: (scenes: VideoScene[]) => void
  /** The seller's own video (the files and the upload), shown after the maker. */
  own?: ReactNode
  /** The voice the workspace saved (`getStatus` `aiInUse.voice.voice`). */
  savedVoice?: string | null
  /** The name to show for `savedVoice` when it is an ElevenLabs voice id. */
  savedVoiceName?: string | null
  voiceCreditsPerCall?: number
  scenes: readonly VideoScene[]
  workspaceId: string
}) => {
  const t = useTranslations()
  // The slideshow is the default: it is free of a provider charge.
  // An AI video that is being made, or failed, is shown when the step opens again.
  const [filming, setFilming] = useState(
    aiFilmed !== undefined && aiFilmed.creation.phase !== "idle",
  )
  const busy = creation.isRunning
  const drawCount = scenes.filter((scene) => scene.file === null).length
  const drawsMissing = drawCount > 0
  const needsImageAi = drawsMissing && !canDraw
  const { format, pickedVoice, setFormat, setPickedVoice, voice } = choices
  const [choosingVoice, setChoosingVoice] = useState(false)
  const voiceName = pickedVoice?.id ?? savedVoice ?? null
  const voiceShownAs =
    pickedVoice?.name ??
    savedVoiceName ??
    (voiceName ? voiceLabel(voiceName) : "")
  const characters = scenes.reduce((sum, scene) => sum + scene.text.length, 0)
  const render = () =>
    onRender({
      kind: "video",
      ...format,
      scenes: sceneRequestOf(scenes),
      voice: canSpeak && voice,
      ...(canSpeak && voice && voiceName ? { voiceName } : {}),
    })
  const modes = aiFilmed ? (
    <fieldset
      aria-label={t("socialPostsAi.aiVideo.modeLabel")}
      className="grid grid-cols-2 gap-2"
    >
      <ChoiceCard
        description={t("socialPostsAi.aiVideo.assembleHint")}
        onSelect={() => setFilming(false)}
        selected={!filming}
        title={t("socialPostsAi.aiVideo.assembleTitle")}
      />
      <ChoiceCard
        description={t("socialPostsAi.aiVideo.aiHint")}
        onSelect={() => setFilming(true)}
        selected={filming}
        title={t("socialPostsAi.aiVideo.aiTitle")}
      />
    </fieldset>
  ) : null
  // The server renders no slideshow: only the AI video is offered, or nothing.
  if (!canMakeVideo) {
    return aiFilmed ? (
      <StepAiVideo {...aiFilmed} own={own} workspaceId={workspaceId} />
    ) : (
      own
    )
  }
  if (aiFilmed && filming) {
    return (
      <div className="space-y-3">
        {modes}
        <StepAiVideo {...aiFilmed} own={own} workspaceId={workspaceId} />
      </div>
    )
  }
  return (
    <div className="space-y-3">
      {modes}
      {drawsMissing && (
        <p className="text-muted-foreground text-sm">
          {t("aiPlatform.imageCount", { count: drawCount })}
        </p>
      )}
      {canSpeak && voice && price !== undefined && (
        <p className="text-muted-foreground text-sm">
          {t("aiPlatform.speechEstimate", {
            count: scenes.length,
            price: Number((price * scenes.length).toFixed(6)),
          })}
        </p>
      )}
      <VideoScenesEditor
        canSpeak={canSpeak}
        disabled={busy}
        maxScenes={maxScenes}
        onChange={onScenesChange}
        onVoiceChange={choices.setVoice}
        scenes={scenes}
        voice={voice}
        workspaceId={workspaceId}
      />
      {canSpeak && voice ? (
        <div className="space-y-2">
          <div className="flex min-h-8 pointer-coarse:min-h-11 items-center justify-between gap-3">
            <span className="text-sm">
              {voiceName
                ? t("socialPostsAi.video.voiceNamed", {
                    voice: voiceShownAs,
                  })
                : t("socialPostsAi.video.voiceName")}
            </span>
            <Button
              className="h-auto min-h-8 pointer-coarse:min-h-11 p-0 font-semibold text-[13px]"
              disabled={busy}
              onClick={() => setChoosingVoice(!choosingVoice)}
              type="button"
              variant="link"
            >
              {t("socialPostsAi.aiInUse.change")}
            </Button>
          </div>
          {choosingVoice ? (
            <VoiceChoice
              characters={characters}
              destinationId={destinationId}
              disabled={busy}
              language={language}
              onPick={setPickedVoice}
              value={voiceName}
              workspaceId={workspaceId}
            />
          ) : null}
        </div>
      ) : null}
      <VideoFormatOptions disabled={busy} onChange={setFormat} value={format} />
      <MediaJobProgress
        creation={creation}
        kind="video"
        onRetry={render}
        workspaceId={workspaceId}
      />
      <RenderFooter
        busy={busy}
        disabled={
          busy ||
          otherBusy ||
          !areScenesValid(scenes, maxScenes) ||
          needsImageAi
        }
        label={t("socialPostsAi.video.render")}
        note={
          drawsMissing
            ? t(
                needsImageAi
                  ? "socialPostsAi.video.needsImageAi"
                  : "socialPostsAi.video.drawsMissing",
              )
            : undefined
        }
        onClick={render}
        otherBusy={otherBusy}
      />
      {own}
    </div>
  )
}
