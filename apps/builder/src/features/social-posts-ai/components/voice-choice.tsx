"use client"

import { cn } from "@chatbotx.io/ui/lib/utils"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { useCanManageWorkspaceSettings } from "@/features/workspaces/provider/workspace-settings-access-provider"
import { useAiChoices, useUpdateAiChoice } from "../hooks/use-ai-choices"
import { ElevenLabsVoicePicker } from "./elevenlabs-voice-picker"
import { VoicePicker } from "./voice-picker"

const ELEVENLABS = "elevenlabs"

/** The voice a video is read in, with the name to show for it. */
export type PickedVoice = { id: string; name: string }

/**
 * The voice picker of a video, wired to the workspace: choosing a voice is
 * reported to the screen (it goes with the video) and saved as the workspace's
 * voice, like every other AI choice, so the next video starts with it. With
 * both OpenAI and ElevenLabs connected a settings admin first picks who reads;
 * any other member reads with the workspace's provider.
 */
export const VoiceChoice = ({
  characters,
  destinationId,
  disabled,
  language,
  onPick,
  value,
  workspaceId,
}: {
  /** How many characters the video reads (the ElevenLabs cost line). */
  characters?: number
  /** The first destination of the post: its page's language picks the ElevenLabs voices. */
  destinationId?: string
  disabled: boolean
  /** The language the post is written in; `null`: the page's. */
  language: string | null
  onPick: (voice: PickedVoice) => void
  value: string | null
  workspaceId: string
}) => {
  const t = useTranslations("socialPostsAi.video")
  const state = useAiChoices(workspaceId).data?.voice
  const save = useUpdateAiChoice({ notifyOnError: false })
  // The saved voice is the whole workspace's choice: only a settings admin keeps it.
  const canSaveChoice = useCanManageWorkspaceSettings()
  const options = state?.options ?? []
  const current = state?.current
  const active = current?.integrationId ?? options[0]?.integrationId
  // The server checks a voice against the workspace's provider, so a member
  // who cannot change that provider only sees its voices.
  const groups = canSaveChoice
    ? options
    : options.filter((item) => item.integrationId === active)
  const [picked, setProvider] = useState<string | null>(null)
  const provider = picked ?? active
  const group = groups.find((item) => item.integrationId === provider)
  const choose = (voice: PickedVoice) => {
    onPick(voice)
    // A voice is saved together with the AI that reads it: the choice service
    // stores one whole choice per task (integration, model and voice) and has
    // no "change only the voice". The voice goes with the video either way.
    const model =
      current?.integrationId === provider
        ? current.model
        : group?.models[0]?.value
    if (canSaveChoice && provider && model) {
      save.mutate({
        integrationId: provider,
        model,
        task: "voice",
        voice: voice.id,
        workspaceId,
      })
    }
  }
  return (
    <div className="space-y-2">
      {groups.length > 1 ? (
        <fieldset className="flex min-w-0 flex-wrap gap-2">
          <legend className="sr-only">{t("voiceProvider")}</legend>
          {groups.map((item) => (
            <button
              aria-pressed={item.integrationId === provider}
              className={cn(
                "min-h-11 rounded-full border px-3.5 font-medium text-sm outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60",
                item.integrationId === provider
                  ? "border-primary bg-primary/10 font-semibold text-primary"
                  : "bg-card",
              )}
              disabled={disabled}
              key={item.integrationId}
              onClick={() => setProvider(item.integrationId)}
              type="button"
            >
              {item.label}
            </button>
          ))}
        </fieldset>
      ) : null}
      {provider === ELEVENLABS ? (
        <ElevenLabsVoicePicker
          characters={characters}
          destinationId={destinationId}
          disabled={disabled}
          language={language}
          onPick={(voice) => choose({ id: voice.voiceId, name: voice.name })}
          value={value}
          workspaceId={workspaceId}
        />
      ) : (
        <VoicePicker
          disabled={disabled}
          onPick={(voice) => choose({ id: voice, name: voice })}
          value={value}
        />
      )}
      {save.isError ? (
        <p className="text-destructive text-sm" role="alert">
          {t("voiceSaveError")}
        </p>
      ) : null}
    </div>
  )
}
