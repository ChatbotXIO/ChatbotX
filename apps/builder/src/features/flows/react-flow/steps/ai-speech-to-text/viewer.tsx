"use client"

import type { AISpeechToTextSchema } from "@chatbotx.io/flow-config"
import { useTranslations } from "next-intl"
import { getAiProviderLabelKey } from "@/features/ai-agents/lib/ai-provider-label"
import { AIIcon } from "../ai-generate-text/components/ai-icon"
import { AiPlatformStepModel } from "../ai-generate-text/components/ai-platform-step-model"
import { StepStateHandles } from "../base/step-state-handles"

type AISpeechToTextViewerProps = {
  data: AISpeechToTextSchema
}

const AISpeechToTextViewer = (props: AISpeechToTextViewerProps) => {
  const { data } = props
  const t = useTranslations()

  return (
    <div className="flex flex-col gap-4 py-4">
      <div className="flex w-full items-center justify-center gap-2 text-center font-bold">
        <AIIcon
          label={t("fields.flows.aiSpeechToText", {
            aiName: t(getAiProviderLabelKey(data.provider)),
          })}
          provider={data.provider}
        />
      </div>
      {data.provider === "aiPlatform" && (
        <AiPlatformStepModel capability="speechToText" model={data.model} />
      )}
      <StepStateHandles states={data.states} />
    </div>
  )
}

export default AISpeechToTextViewer
