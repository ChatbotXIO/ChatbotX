"use client"

import {
  type AIAgentPlatformModel,
  type AIAgentProviderModels,
  isAiPlatformModelConfig,
} from "@chatbotx.io/database/partials"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { useTranslations } from "next-intl"
import { useWatch } from "react-hook-form"
import { AiPlatformWarning } from "@/features/ai-platform/components/ai-platform-warning-badge"
import { aiPlatformModelOptions } from "@/features/ai-platform/lib/model-options"
import type { AiPlatformStatusResource } from "@/features/ai-platform/schema/public"

export function buildAgentPlatformModels(
  status: AiPlatformStatusResource,
  storedModels: AIAgentProviderModels = [],
): AIAgentPlatformModel[] {
  const saved = storedModels.find(isAiPlatformModelConfig)
  if (saved) {
    return [saved]
  }
  if (status.enabled && status.available && status.defaultModels.chat) {
    return [{ kind: "aiPlatform", model: "" }]
  }
  return []
}

export function AiAgentPlatformModelField({
  name,
  status,
}: {
  name: string
  status: AiPlatformStatusResource
}) {
  const t = useTranslations()
  const model: string = useWatch({ name })
  const options = aiPlatformModelOptions(status, "chat")

  return (
    <div className="flex flex-col gap-2">
      <SelectField
        disabled={!(status.enabled && status.available && options.length)}
        label={`${t("aiProviders.aiPlatform")} ${t("fields.model.label")}`}
        name={name}
        options={options}
        placeholder={model || t("aiPlatform.flow.defaultModel")}
        required
        value={model || status.defaultModels.chat}
      />
      <AiPlatformWarning
        capability="chat"
        context="agent"
        model={model}
        status={status}
      />
    </div>
  )
}
