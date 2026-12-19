"use client"

import type {
  PlatformAiCapability,
  PlatformAiCreditPrice,
} from "@chatbotx.io/business/ai-platform/client"
import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import type { SelectOption } from "@chatbotx.io/ui/components/form/select-field"
import { useTranslations } from "next-intl"
import { useMemo } from "react"
import { useAiPlatformStatus } from "../hooks/use-ai-platform-status"

type TranslationFn = ReturnType<typeof useTranslations>

/** "195 / 780 credits per 1M tokens" or "50 credits per call". */
export const formatCreditPrice = (
  t: TranslationFn,
  price: PlatformAiCreditPrice,
): string => {
  switch (price.type) {
    case "token":
      return t("aiPlatform.flow.tokenPrice", {
        input: price.inputPer1M,
        output: price.outputPer1M,
      })
    case "embedding":
      return t("aiPlatform.flow.embeddingPrice", { input: price.inputPer1M })
    case "perMinute":
      return t("aiPlatform.flow.perMinutePrice", { price: price.perMinute })
    case "perCall":
      return t("aiPlatform.flow.perCallPrice", { price: price.perCall })
    default: {
      const exhaustive: never = price
      return exhaustive
    }
  }
}

/**
 * Model picker of an AI Platform step: "Default" (`""`, preselected) first,
 * then every enabled model that can do what the step needs, with its price in
 * credits. Only models with `capability` are listed (reading images or PDFs
 * needs `imageInput` / `fileInput`).
 */
export function AiPlatformModelSelect({
  name,
  capability,
}: {
  name: string
  capability: PlatformAiCapability
}) {
  const t = useTranslations()
  const { data: status } = useAiPlatformStatus()

  const options = useMemo<SelectOption[]>(() => {
    const defaultModel = status?.defaultModels[capability]
    const defaultConfig = status?.models.find(
      (model) => model.model === defaultModel,
    )
    return [
      {
        value: "",
        label: defaultModel
          ? t("aiPlatform.flow.defaultModelNamed", {
              model:
                defaultConfig?.name ??
                defaultConfig?.providerModel ??
                defaultModel,
            })
          : t("aiPlatform.flow.defaultModel"),
      },
      ...(status?.models ?? [])
        .filter((model) => model.capabilities.includes(capability))
        .map((model) => ({
          value: model.model,
          label: `${model.name ?? model.providerModel ?? model.model} · ${formatCreditPrice(t, model.creditPrice)}`,
        })),
    ]
  }, [status, capability, t])

  return (
    <ComboboxField
      description={t("aiPlatform.flow.modelDescription")}
      emptyText={t("actions.noRecordFound")}
      label={t("fields.model.label")}
      name={name}
      options={options}
      placeholder={t("aiPlatform.flow.defaultModel")}
    />
  )
}
