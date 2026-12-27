import { useTranslations } from "next-intl"

const supportedFeatures = [
  "chat",
  "embedding",
  "aiGenerateText",
  "aiGenerateTextAgent",
  "aiGenerateImage",
  "aiEditImage",
  "aiAnalyzeImage",
  "aiSpeechToText",
  "aiTextToSpeech",
  "aiExtractData",
] as const

/** Include supported features even with no calls, and retain unfamiliar ledger values. */
export function aiCreditFeatureOptions(recorded: string[], selected?: string) {
  return [
    ...new Set([
      ...supportedFeatures,
      ...recorded,
      ...(selected ? [selected] : []),
    ]),
  ]
}

export function useAiCreditFeatureLabel() {
  const platform = useTranslations("aiPlatform")
  const actions = useTranslations("flows.actions")
  const text = useTranslations("flows.aiGenerateText")
  const labels = {
    chat: platform("capabilities.chat"),
    embedding: platform("capabilities.embedding"),
    aiGenerateText: text("label", { name: platform("title") }),
    aiGenerateTextAgent: actions("aiGenerateTextAgent"),
    aiGenerateImage: platform("capabilities.imageGenerate"),
    aiEditImage: platform("capabilities.imageEdit"),
    aiAnalyzeImage: actions("aiAnalyzeImage"),
    aiSpeechToText: platform("capabilities.speechToText"),
    aiTextToSpeech: platform("capabilities.textToSpeech"),
    aiExtractData: actions("aiExtractData"),
  } satisfies Record<(typeof supportedFeatures)[number], string>
  return (feature: string) =>
    Object.hasOwn(labels, feature)
      ? labels[feature as keyof typeof labels]
      : feature
}
