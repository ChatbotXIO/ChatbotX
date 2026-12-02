"use client"

import type { AIProvider } from "@chatbotx.io/ai"
import {
  claudeModelOptions,
  deepseekModelOptions,
  geminiModelOptions,
  museModelOptions,
  openaiModelOptions,
  openrouterModelOptions,
} from "@chatbotx.io/ai"
import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import type {
  SelectFieldProps,
  SelectOption,
} from "@chatbotx.io/ui/components/form/select-field"
import { useTranslations } from "next-intl"
import { useMemo } from "react"
import { type FieldValues, useWatch } from "react-hook-form"
import {
  filterPlatformModelOptions,
  PlatformModelNotice,
  usePlatformModelFilter,
} from "@/features/integration-ai/components/platform-model-filter"

const modelOptions: Record<AIProvider, SelectOption[]> = {
  openai: openaiModelOptions,
  claude: claudeModelOptions,
  gemini: geminiModelOptions,
  deepseek: deepseekModelOptions,
  openrouter: openrouterModelOptions,
  muse: museModelOptions,
}

type AIModelSelectProps = SelectFieldProps<FieldValues> & {
  provider: AIProvider | "openaiCompatible"
}

export const AIModelSelect = (props: AIModelSelectProps) => {
  const { provider, ...rest } = props
  const t = useTranslations()

  const { allowed } = usePlatformModelFilter(provider, "chat")
  const model = useWatch({ name: rest.name }) as string | undefined
  const options = useMemo(
    () =>
      provider === "openaiCompatible"
        ? []
        : filterPlatformModelOptions(modelOptions[provider] ?? [], allowed),
    [provider, allowed],
  )

  return (
    <div className="space-y-1">
      <ComboboxField
        emptyText={t("actions.noRecordFound")}
        label={t("fields.model.label")}
        options={options}
        placeholder={t("actions.pleaseSelect")}
        {...rest}
      />
      <PlatformModelNotice allowed={allowed} model={model} />
    </div>
  )
}
