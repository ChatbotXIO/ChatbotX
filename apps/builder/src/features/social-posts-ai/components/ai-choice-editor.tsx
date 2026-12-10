"use client"

import type { PostAiTask } from "@chatbotx.io/database/partials"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { useTranslations } from "next-intl"
import { type ReactNode, useState } from "react"
import { optionChipClass } from "@/features/social-posts/lib/segment-styles"
import type { AiChoices } from "../hooks/use-ai-choices"
import { ElevenLabsVoicePicker } from "./elevenlabs-voice-picker"
import { TASK_LABEL_KEYS, voiceLabel } from "./task-labels"

type TaskState = AiChoices[PostAiTask]

export type PickedChoice = {
  integrationId: string
  model: string
  /** An OpenAI voice name, or an ElevenLabs voice id. */
  voice?: string
}

/** The voices of ElevenLabs come from the seller's account, not from the options. */
const ELEVENLABS = "elevenlabs"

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

/** One list of choices (models or voices) as a dropdown: long lists stay one line tall. */
const ChoiceSelect = ({
  label,
  onPick,
  options,
  value,
}: {
  label: string
  onPick: (value: string) => void
  options: readonly { label: string; value: string }[]
  value: string | null
}) => (
  <Select
    onValueChange={(next) => {
      // The shown choice may be only the default: picking it saves it.
      if (typeof next === "string") {
        onPick(next)
      }
    }}
    value={value}
  >
    <SelectTrigger aria-label={label} className="w-full sm:max-w-xs">
      <SelectValue placeholder={label}>
        {options.find((option) => option.value === value)?.label}
      </SelectValue>
    </SelectTrigger>
    <SelectContent>
      {options.map((option) => (
        <SelectItem key={option.value} value={option.value}>
          {option.label}
        </SelectItem>
      ))}
    </SelectContent>
  </Select>
)

/**
 * The block under the rows: the connected providers that can do the job and,
 * for the provider being looked at, its models (and voices for the voice-over)
 * in dropdowns. Choosing a model saves at once; choosing only a provider saves
 * nothing, so a model is never picked for the member.
 */
export const AiChoiceEditor = ({
  onPick,
  state,
  task,
  workspaceId,
}: {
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
  const hasAccountVoices = task === "voice" && provider === ELEVENLABS
  // A new model keeps the voice in use; a new voice keeps the model in use.
  const pickModel = (model: string) =>
    onPick({
      integrationId: provider,
      model,
      voice: task === "voice" ? (chosen?.voice ?? undefined) : undefined,
    })
  const pickVoice = (voice: string) =>
    onPick({
      integrationId: provider,
      model: chosen?.model ?? group?.models[0]?.value ?? "",
      voice,
    })
  return (
    <div className="flex flex-col gap-3 rounded-xl border bg-muted/40 p-3.5">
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
      {hasAccountVoices ? (
        <ElevenLabsVoicePicker
          disabled={false}
          onPick={(voice) => pickVoice(voice.voiceId)}
          value={chosen?.voice ?? null}
          workspaceId={workspaceId}
        />
      ) : (
        <EditorRow label={t("fields.model.label")}>
          <ChoiceSelect
            label={t("fields.model.label")}
            onPick={pickModel}
            options={group?.models ?? []}
            value={chosen?.model ?? null}
          />
        </EditorRow>
      )}
      {group?.voices ? (
        <EditorRow label={t("socialPostsAi.video.voice")}>
          <ChoiceSelect
            label={t("socialPostsAi.video.voice")}
            onPick={pickVoice}
            options={group.voices.map((voice) => ({
              label: voiceLabel(voice.label),
              value: voice.value,
            }))}
            value={chosen?.voice ?? null}
          />
        </EditorRow>
      ) : null}
    </div>
  )
}
