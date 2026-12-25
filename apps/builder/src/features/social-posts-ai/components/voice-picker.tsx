"use client"

import type { AITextToSpeechVoiceType } from "@chatbotx.io/flow-config"
import { useTranslations } from "next-intl"
import {
  POST_STUDIO_VOICES,
  VOICE_PREVIEWS_COMMITTED,
  voicePreviewPath,
} from "../lib/voice-previews"
import { VoiceSelect } from "./voice-select"

/**
 * The OpenAI voices of the text-to-speech step, each with a short preview to
 * hear when its file exists. Choosing only reports the voice; the screen saves
 * it for the workspace and sends it with the video.
 */
export const VoicePicker = ({
  allowedVoices,
  disabled,
  onPick,
  value,
  withPreview = VOICE_PREVIEWS_COMMITTED,
}: {
  allowedVoices?: string[]
  disabled: boolean
  onPick: (voice: AITextToSpeechVoiceType) => void
  /** Whether the preview files are committed (a test passes its own). */
  withPreview?: boolean
  value: string | null
}) => {
  const t = useTranslations("socialPostsAi.video")
  return (
    <VoiceSelect
      disabled={disabled}
      label={t("voiceName")}
      onPick={(voice) => {
        const picked = POST_STUDIO_VOICES.find((item) => item === voice)
        if (picked) {
          onPick(picked)
        }
      }}
      options={POST_STUDIO_VOICES.filter(
        (voice) => !allowedVoices || allowedVoices.includes(voice),
      ).map((voice) => ({
        label: voice,
        previewSrc: withPreview ? voicePreviewPath(voice) : null,
        value: voice,
      }))}
      value={value}
    />
  )
}
