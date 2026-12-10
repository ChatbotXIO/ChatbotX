"use client"

import type { AITextToSpeechVoiceType } from "@chatbotx.io/flow-config"
import { useTranslations } from "next-intl"
import {
  POST_STUDIO_VOICES,
  VOICE_PREVIEWS_COMMITTED,
  voicePreviewPath,
} from "../lib/voice-previews"
import { VoiceOption } from "./voice-option"

/**
 * The OpenAI voices of the text-to-speech step, each with a short preview to
 * hear when its file exists. Choosing only reports the voice; the screen saves
 * it for the workspace and sends it with the video.
 */
export const VoicePicker = ({
  disabled,
  onPick,
  value,
  withPreview = VOICE_PREVIEWS_COMMITTED,
}: {
  disabled: boolean
  onPick: (voice: AITextToSpeechVoiceType) => void
  /** Whether the preview files are committed (a test passes its own). */
  withPreview?: boolean
  value: string | null
}) => {
  const t = useTranslations("socialPostsAi.video")
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="font-semibold text-sm">{t("voiceName")}</legend>
      <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
        {POST_STUDIO_VOICES.map((voice) => (
          <VoiceOption
            disabled={disabled}
            key={voice}
            label={voice}
            onPick={() => onPick(voice)}
            previewSrc={withPreview ? voicePreviewPath(voice) : null}
            selected={voice === value}
          />
        ))}
      </ul>
    </fieldset>
  )
}
