"use client"

import {
  geminiImageModelOptions,
  museImageModelOptions,
  openaiImageModelOptions,
} from "@chatbotx.io/ai"
import type { AIGenerateImageProvider } from "@chatbotx.io/flow-config"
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

const imageModelOptions: Record<AIGenerateImageProvider, SelectOption[]> = {
  openai: openaiImageModelOptions,
  gemini: geminiImageModelOptions,
  muse: museImageModelOptions,
}

type AIModelSelectProps = SelectFieldProps<FieldValues> & {
  provider: AIGenerateImageProvider
  /** Image edit runs the same models under its own policy capability. */
  capability?: "imageGenerate" | "imageEdit"
}

export const AIModelSelect = (props: AIModelSelectProps) => {
  const { provider, capability = "imageGenerate", ...rest } = props
  const t = useTranslations()

  const { allowed } = usePlatformModelFilter(provider, capability)
  const model = useWatch({ name: rest.name }) as string | undefined
  const options = useMemo(
    () =>
      filterPlatformModelOptions(imageModelOptions[provider] ?? [], allowed),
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
