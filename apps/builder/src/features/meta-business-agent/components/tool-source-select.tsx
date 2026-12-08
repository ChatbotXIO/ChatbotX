"use client"

import { TOOL_CONVERSATION_FIELDS } from "@chatbotx.io/business/meta-business-agent/constants"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { useTranslations } from "next-intl"
import type {
  ConversationField,
  ToolParameterSource,
} from "../lib/connection-types"
import { CONVERSATION_FIELD_LABEL_KEYS } from "../lib/tool-labels"
import { OptionSelect, type SelectOption } from "./option-select"

type ConversationChoice = `conversation:${ConversationField}`
type SourceChoice = "agent" | "fixed" | ConversationChoice

const CONVERSATION_CHOICES = TOOL_CONVERSATION_FIELDS.map((field) => ({
  field,
  value: `conversation:${field}` as ConversationChoice,
}))

const choiceOf = (source: ToolParameterSource): SourceChoice =>
  source.source === "conversation"
    ? `conversation:${source.field}`
    : source.source

const sourceOf = (
  choice: SourceChoice,
  previous: ToolParameterSource,
): ToolParameterSource => {
  if (choice === "fixed") {
    return {
      source: "fixed",
      value: previous.source === "fixed" ? previous.value : "",
    }
  }
  const field = CONVERSATION_CHOICES.find((entry) => entry.value === choice)
  return field
    ? { source: "conversation", field: field.field }
    : { source: "agent" }
}

type ToolSourceSelectProps = {
  /** The parameter's name, for the accessible labels. */
  name: string
  value: ToolParameterSource
  onChange: (source: ToolParameterSource) => void
  disabled: boolean
}

/** "Value comes from": the AI asks, a fixed value, or a field of the conversation. */
export function ToolSourceSelect({
  name,
  value,
  onChange,
  disabled,
}: ToolSourceSelectProps) {
  const t = useTranslations()
  const options: SelectOption<SourceChoice>[] = [
    { value: "agent", label: t("metaBusinessAgent.toolEditor.source.agent") },
    { value: "fixed", label: t("metaBusinessAgent.toolEditor.source.fixed") },
    ...CONVERSATION_CHOICES.map(({ field, value: choice }) => ({
      value: choice,
      label: t("metaBusinessAgent.toolEditor.source.conversation", {
        field: t(CONVERSATION_FIELD_LABEL_KEYS[field]),
      }),
    })),
  ]
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <OptionSelect
        ariaLabel={t("metaBusinessAgent.toolEditor.source.label", { name })}
        className="w-full"
        disabled={disabled}
        onChange={(choice) => onChange(sourceOf(choice, value))}
        options={options}
        value={choiceOf(value)}
      />
      {value.source === "fixed" ? (
        <Input
          aria-label={t("metaBusinessAgent.toolEditor.source.fixedValue", {
            name,
          })}
          disabled={disabled}
          onChange={(event) =>
            onChange({ source: "fixed", value: event.target.value })
          }
          value={value.value}
        />
      ) : null}
    </div>
  )
}
