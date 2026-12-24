"use client"

import type { AIAnalyzeImageSchema } from "@chatbotx.io/flow-config"
import { useTranslations } from "next-intl"
import { getAiProviderLabelKey } from "@/features/ai-agents/lib/ai-provider-label"
import { useFlowTemplate } from "../../stores/flow-template-store-provider"
import { AIIcon } from "../ai-generate-text/components/ai-icon"
import { AiPlatformStepModel } from "../ai-generate-text/components/ai-platform-step-model"
import { getOpenaiCompatibleStepProviderLabel } from "../ai-generate-text/components/openai-compatible-label"
import { StepStateHandles } from "../base/step-state-handles"

type AIAnalyzeImageViewerProps = {
  data: AIAnalyzeImageSchema
}

export const AIAnalyzeImageViewer = (props: AIAnalyzeImageViewerProps) => {
  const { data } = props
  const t = useTranslations()
  const openaiCompatibleIntegrations = useFlowTemplate(
    (store) => store.openaiCompatibleIntegrations,
  )

  return (
    <div className="flex flex-col gap-4 py-4">
      <div className="flex w-full items-center justify-center gap-2 text-center font-bold">
        <AIIcon
          label={t("fields.flows.aiAnalyzeImage", {
            aiName: getOpenaiCompatibleStepProviderLabel({
              fallback: t(getAiProviderLabelKey(data.provider)),
              integrations: openaiCompatibleIntegrations,
              step: data,
            }),
          })}
          provider={data.provider}
        />
      </div>
      {data.provider === "aiPlatform" && (
        <AiPlatformStepModel capability="imageInput" model={data.model} />
      )}
      <StepStateHandles states={data.states} />
    </div>
  )
}
