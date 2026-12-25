"use client"

import type { PlatformAiCapability } from "@chatbotx.io/business/ai-platform/client"
import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import { useTranslations } from "next-intl"
import { useMemo } from "react"
import { useWatch } from "react-hook-form"
import { useAiPlatformStatus } from "../hooks/use-ai-platform-status"
import { aiPlatformModelOptions } from "../lib/model-options"

export function AiPlatformModelSelect({
  name,
  capability,
  disabled,
  allowPinDefault = false,
}: {
  name: string
  disabled?: boolean
  allowPinDefault?: boolean
  capability: PlatformAiCapability
}) {
  const t = useTranslations()
  const { data: status } = useAiPlatformStatus()
  const model: string | undefined = useWatch({ name })
  const options = useMemo(() => {
    const choices = aiPlatformModelOptions(status, capability)
    const defaultModel = status?.defaultModels[capability]
    const current = choices.find((option) => option.value === defaultModel)
    if (allowPinDefault && current) {
      return [
        {
          value: "",
          label: t("aiPlatform.flow.defaultModelNamed", {
            model: current.label,
          }),
        },
        ...choices,
      ]
    }
    return choices.map((option) =>
      option.value === defaultModel && model !== defaultModel
        ? { ...option, value: "" }
        : option,
    )
  }, [status, capability, model, allowPinDefault, t])

  return (
    <ComboboxField
      disabled={disabled}
      emptyText={t("actions.noRecordFound")}
      label={t("fields.model.label")}
      name={name}
      options={options}
      placeholder={
        options.find((entry) => entry.value === "")?.label ??
        t("aiPlatform.flow.defaultModel")
      }
    />
  )
}
