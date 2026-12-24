"use client"

import type { AITextToSpeechProvider } from "@chatbotx.io/flow-config"
import { useTranslations } from "next-intl"
import { useWatch } from "react-hook-form"
import { getAiProviderLabelKey } from "@/features/ai-agents/lib/ai-provider-label"
import { AIIcon } from "../ai-generate-text/components/ai-icon"
import { BaseStepEditor } from "../base/editor"
import { AIModelDialog } from "./components/ai-model-dialog"

type AITextToSpeechEditorProps = {
  parentName: string
}

const AITextToSpeechEditor = ({ parentName }: AITextToSpeechEditorProps) => {
  const t = useTranslations()
  const provider: AITextToSpeechProvider =
    useWatch({ name: `${parentName}.provider` }) ?? "openai"

  return (
    <BaseStepEditor
      iconNode={<AIIcon provider={provider} showLabel={false} />}
      title={t("fields.flows.aiTextToSpeech", {
        aiName: t(getAiProviderLabelKey(provider)),
      })}
    >
      <AIModelDialog parentName={parentName} />
    </BaseStepEditor>
  )
}

export default AITextToSpeechEditor
