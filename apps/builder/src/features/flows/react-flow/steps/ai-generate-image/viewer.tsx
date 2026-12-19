"use client"

import type { AIGenerateImageSchema } from "@chatbotx.io/flow-config"
import { useTranslations } from "next-intl"
import { getAiProviderLabelKey } from "@/features/ai-agents/lib/ai-provider-label"
import { AiPlatformWarningBadge } from "@/features/ai-platform/components/ai-platform-warning-badge"
import { AIIcon } from "../ai-generate-text/components/ai-icon"
import { StepStateHandles } from "../base/step-state-handles"

type AIGenerateImageViewerProps = {
  data: AIGenerateImageSchema
}

export const AIGenerateImageViewer = (props: AIGenerateImageViewerProps) => {
  const { data } = props
  const t = useTranslations()

  return (
    <div className="flex flex-col gap-4 py-4">
      <div className="flex w-full items-center justify-center gap-2 text-center font-bold">
        <AIIcon
          label={t("fields.flows.aiGenerateImage", {
            aiName: t(getAiProviderLabelKey(data.provider)),
          })}
          provider={data.provider}
        />
      </div>
      {data.provider === "aiPlatform" && (
        <div className="flex justify-center">
          <AiPlatformWarningBadge
            capability="imageGenerate"
            model={data.model}
          />
        </div>
      )}
      <StepStateHandles states={data.states} />
    </div>
  )
}
