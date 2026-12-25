"use client"

import type { PostAiTask } from "@chatbotx.io/database/partials"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import {
  AI_VIDEO_DEFAULT_RESOLUTION,
  AI_VIDEO_DEFAULT_WATERMARK,
  type AiVideoResolution,
  isSeedanceModel,
  SEEDANCE_MODEL_CAPABILITIES,
} from "@chatbotx.io/utils/video-models"
import { useTranslations } from "next-intl"
import { type ReactNode, useState } from "react"
import { optionChipClass } from "@/features/social-posts/lib/segment-styles"
import type { AiChoices } from "../hooks/use-ai-choices"
import { ChoiceSelect } from "./choice-select"
import { ElevenLabsVoicePicker } from "./elevenlabs-voice-picker"
import { TASK_LABEL_KEYS, voiceLabel } from "./task-labels"

type TaskState = AiChoices[PostAiTask]

export type PickedChoice = {
  integrationId: string
  model: string
  /** The `video` task only: the output resolution. */
  resolution?: AiVideoResolution
  /** An OpenAI voice name, or an ElevenLabs voice id. */
  voice?: string
  /** The `video` task only: the provider's `AI Generated` watermark. */
  watermark?: boolean
}

/** The voices of ElevenLabs come from the seller's account, not from the options. */
const ELEVENLABS = "elevenlabs"
const SEEDANCE = "seedance"

/** A label and its control on one row from `sm` up, stacked on a phone. */
const EditorRow = ({
  children,
  label,
}: {
  children: ReactNode
  label: string
}) => (
  <div className="grid gap-1.5 sm:grid-cols-[7rem_1fr] sm:items-center sm:gap-3">
    <span className="text-muted-foreground text-xs">{label}</span>
    <div className="min-w-0">{children}</div>
  </div>
)

/**
 * The block under the rows: the connected providers that can do the job and,
 * for the provider being looked at, its models (and voices for the voice-over)
 * in dropdowns. Choosing a model saves at once; choosing only a provider saves
 * nothing, so a model is never picked for the member.
 */
export const AiChoiceEditor = ({
  isSaving,
  onPick,
  state,
  task,
  workspaceId,
}: {
  /** A pick is being stored: the next one builds on it, so it waits. */
  isSaving: boolean
  onPick: (choice: PickedChoice) => void
  state: TaskState
  task: PostAiTask
  workspaceId: string
}) => {
  const t = useTranslations()
  const [provider, setProvider] = useState(
    state.current?.integrationId ?? state.options[0]?.integrationId ?? "",
  )
  const group = state.options.find((item) => item.integrationId === provider)
  // The saved choice, when it belongs to the provider being looked at.
  const chosen =
    state.current?.integrationId === provider ? state.current : null
  const speechOptions = (model?: string) =>
    group?.models.find(
      (option) => option.value === (model ?? group.models[0]?.value),
    )?.voices
  const allowedVoices = speechOptions(chosen?.model)
  const hasAccountVoices = task === "voice" && provider === ELEVENLABS
  const isVideo = task === "video" && provider === SEEDANCE
  const videoModel = chosen?.model ?? group?.models[0]?.value ?? ""
  const capability = isSeedanceModel(videoModel)
    ? SEEDANCE_MODEL_CAPABILITIES[videoModel]
    : null
  const resolutions = capability?.resolutions ?? []
  const resolution = chosen?.resolution ?? AI_VIDEO_DEFAULT_RESOLUTION
  const watermark = chosen?.watermark ?? AI_VIDEO_DEFAULT_WATERMARK
  const pickVideo = (change: {
    model?: string
    resolution?: AiVideoResolution
    watermark?: boolean
  }) => {
    const model = change.model ?? videoModel
    const kept = change.resolution ?? resolution
    const allowed: readonly AiVideoResolution[] = isSeedanceModel(model)
      ? SEEDANCE_MODEL_CAPABILITIES[model].resolutions
      : []
    onPick({
      integrationId: provider,
      model,
      // A model that lacks the saved resolution falls back to the default.
      resolution:
        allowed.find((item) => item === kept) ?? AI_VIDEO_DEFAULT_RESOLUTION,
      watermark: change.watermark ?? watermark,
    })
  }
  // A new model keeps the voice in use; a new voice keeps the model in use.
  const pickModel = (model: string) =>
    isVideo
      ? pickVideo({ model })
      : onPick({
          integrationId: provider,
          model,
          voice:
            task === "voice" &&
            chosen?.voice &&
            (speechOptions(model)?.includes(chosen.voice) ?? true)
              ? chosen.voice
              : undefined,
        })
  const pickVoice = (voice: string) =>
    onPick({
      integrationId: provider,
      model: chosen?.model ?? group?.models[0]?.value ?? "",
      voice,
    })
  return (
    <fieldset
      className="flex min-w-0 flex-col gap-3 rounded-xl border bg-muted/40 p-3.5"
      disabled={isSaving}
    >
      <span className="font-semibold text-sm">
        {t("socialPostsAi.aiInUse.pick", {
          task: t(TASK_LABEL_KEYS[task]),
        })}
      </span>
      <EditorRow label={t("fields.provider.label")}>
        <div className="flex flex-wrap gap-2">
          {state.options.map((item) => (
            <button
              aria-pressed={item.integrationId === provider}
              className={optionChipClass(item.integrationId === provider)}
              key={item.integrationId}
              onClick={() => setProvider(item.integrationId)}
              type="button"
            >
              {item.label}
            </button>
          ))}
        </div>
      </EditorRow>
      {provider === "aiPlatform" && (
        <p className="text-muted-foreground text-sm">
          {t(
            task === "write"
              ? "aiPlatform.feedBilling"
              : "aiPlatform.callBilling",
          )}
        </p>
      )}
      {hasAccountVoices ? (
        <>
          <EditorRow label={t("socialPostsAi.aiInUse.speech.modelLabel")}>
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap gap-2">
                {(group?.models ?? []).map((item) => (
                  <button
                    aria-pressed={item.value === chosen?.model}
                    className={optionChipClass(item.value === chosen?.model)}
                    disabled={!chosen?.voice}
                    key={item.value}
                    onClick={() => pickModel(item.value)}
                    type="button"
                  >
                    {t(`socialPostsAi.aiInUse.speech.models.${item.value}`)}
                  </button>
                ))}
              </div>
              <span className="text-muted-foreground text-xs">
                {t("socialPostsAi.aiInUse.speech.modelHint")}
              </span>
            </div>
          </EditorRow>
          <ElevenLabsVoicePicker
            disabled={false}
            onPick={(voice) => pickVoice(voice.voiceId)}
            value={chosen?.voice ?? null}
            workspaceId={workspaceId}
          />
        </>
      ) : (
        <EditorRow label={t("fields.model.label")}>
          <ChoiceSelect
            label={t("fields.model.label")}
            onPick={pickModel}
            options={
              group?.models.map((item) =>
                item.value === "@default"
                  ? { ...item, label: t("aiPlatform.flow.defaultModel") }
                  : item,
              ) ?? []
            }
            value={chosen?.model ?? null}
          />
        </EditorRow>
      )}
      {isVideo && chosen ? (
        <>
          <EditorRow label={t("socialPostsAi.aiInUse.video.resolutionLabel")}>
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap gap-2">
                {resolutions.map((item) => (
                  <button
                    aria-pressed={item === resolution}
                    className={optionChipClass(item === resolution)}
                    key={item}
                    onClick={() => pickVideo({ resolution: item })}
                    type="button"
                  >
                    {item}
                  </button>
                ))}
              </div>
              <span className="text-muted-foreground text-xs">
                {t("socialPostsAi.aiInUse.video.resolutionHint")}
              </span>
            </div>
          </EditorRow>
          {capability?.watermark ? (
            <EditorRow label={t("socialPostsAi.aiInUse.video.watermarkLabel")}>
              <Switch
                aria-label={t("socialPostsAi.aiInUse.video.watermarkLabel")}
                checked={watermark}
                onCheckedChange={(next) => pickVideo({ watermark: next })}
              />
            </EditorRow>
          ) : null}
        </>
      ) : null}
      {group?.voices ? (
        <EditorRow label={t("socialPostsAi.video.voice")}>
          <ChoiceSelect
            label={t("socialPostsAi.video.voice")}
            onPick={pickVoice}
            options={group.voices
              .filter(
                (voice) =>
                  !allowedVoices || allowedVoices.includes(voice.value),
              )
              .map((voice) => ({
                label: voiceLabel(voice.label),
                value: voice.value,
              }))}
            value={chosen?.voice ?? null}
          />
        </EditorRow>
      ) : null}
    </fieldset>
  )
}
