import { z } from "zod"

export const openaiEmbeddingModels = z.enum([
  "text-embedding-ada-002",
  "text-embedding-3-small",
  "text-embedding-3-large",
])
export type OpenAIEmbeddingModel = z.infer<typeof openaiEmbeddingModels>

export const openaiModels = z.enum([
  "gpt-6.2-astra",
  "gpt-6.2-sol",
  "gpt-6.1-sol",
  "gpt-6.1-terra",
  "gpt-6-astra",
  "gpt-6-sol",
  "gpt-6-luna",
  "gpt-4.1-mini",
  "gpt-4.1",
  "gpt-4o-mini",
  "gpt-4o",
  "gpt-5.1",
  "gpt-5.2-pro",
  "gpt-5.2",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "gpt-5.5-pro",
  "gpt-5.5",
  "gpt-5.4-pro",
  "gpt-5.4",
  "gpt-5.4-mini",
  "gpt-5.4-nano",
])
export type OpenAIModel = z.infer<typeof openaiModels>

export const openaiAnalyzeImageModelOptions: {
  label: string
  value: OpenAIModel
}[] = [
  {
    label: "GPT-6.2 Astra",
    value: openaiModels.enum["gpt-6.2-astra"],
  },
  {
    label: "GPT-6.2 Sol",
    value: openaiModels.enum["gpt-6.2-sol"],
  },
  {
    label: "GPT-6.1 Sol",
    value: openaiModels.enum["gpt-6.1-sol"],
  },
  {
    label: "GPT-6.1 Terra",
    value: openaiModels.enum["gpt-6.1-terra"],
  },
  {
    label: "GPT-6 Astra",
    value: openaiModels.enum["gpt-6-astra"],
  },
  {
    label: "GPT-6 Sol",
    value: openaiModels.enum["gpt-6-sol"],
  },
  {
    label: "GPT-6 Luna",
    value: openaiModels.enum["gpt-6-luna"],
  },
  {
    label: "GPT-5.6 Sol",
    value: openaiModels.enum["gpt-5.6-sol"],
  },
  {
    label: "GPT-5.6 Terra",
    value: openaiModels.enum["gpt-5.6-terra"],
  },
  {
    label: "GPT-5.6 Luna",
    value: openaiModels.enum["gpt-5.6-luna"],
  },
  {
    label: "GPT-5.5 Pro",
    value: openaiModels.enum["gpt-5.5-pro"],
  },
  {
    label: "GPT-5.5",
    value: openaiModels.enum["gpt-5.5"],
  },
  {
    label: "GPT-5.4 Pro",
    value: openaiModels.enum["gpt-5.4-pro"],
  },
  {
    label: "GPT-5.4",
    value: openaiModels.enum["gpt-5.4"],
  },
  {
    label: "GPT-5.4 mini",
    value: openaiModels.enum["gpt-5.4-mini"],
  },
  {
    label: "GPT-5.4 nano",
    value: openaiModels.enum["gpt-5.4-nano"],
  },
  {
    label: "GPT-5.2",
    value: openaiModels.enum["gpt-5.2"],
  },
  {
    label: "GPT-5.1",
    value: openaiModels.enum["gpt-5.1"],
  },
  {
    label: "GPT-4.1 mini",
    value: openaiModels.enum["gpt-4.1-mini"],
  },
  {
    label: "GPT-4.1",
    value: openaiModels.enum["gpt-4.1"],
  },
  {
    label: "GPT-4o mini",
    value: openaiModels.enum["gpt-4o-mini"],
  },
  {
    label: "GPT-4o",
    value: openaiModels.enum["gpt-4o"],
  },
]

export const openaiModelOptions: { label: string; value: OpenAIModel }[] = [
  {
    label: "GPT-6.2 Astra",
    value: openaiModels.enum["gpt-6.2-astra"],
  },
  {
    label: "GPT-6.2 Sol",
    value: openaiModels.enum["gpt-6.2-sol"],
  },
  {
    label: "GPT-6.1 Sol",
    value: openaiModels.enum["gpt-6.1-sol"],
  },
  {
    label: "GPT-6.1 Terra",
    value: openaiModels.enum["gpt-6.1-terra"],
  },
  {
    label: "GPT-6 Astra",
    value: openaiModels.enum["gpt-6-astra"],
  },
  {
    label: "GPT-6 Sol",
    value: openaiModels.enum["gpt-6-sol"],
  },
  {
    label: "GPT-6 Luna",
    value: openaiModels.enum["gpt-6-luna"],
  },
  {
    label: "GPT-5.6 Sol",
    value: openaiModels.enum["gpt-5.6-sol"],
  },
  {
    label: "GPT-5.6 Terra",
    value: openaiModels.enum["gpt-5.6-terra"],
  },
  {
    label: "GPT-5.6 Luna",
    value: openaiModels.enum["gpt-5.6-luna"],
  },
  {
    label: "GPT-5.5 Pro",
    value: openaiModels.enum["gpt-5.5-pro"],
  },
  {
    label: "GPT-5.5",
    value: openaiModels.enum["gpt-5.5"],
  },
  {
    label: "GPT-5.4 Pro",
    value: openaiModels.enum["gpt-5.4-pro"],
  },
  {
    label: "GPT-5.4",
    value: openaiModels.enum["gpt-5.4"],
  },
  {
    label: "GPT-5.4 Mini",
    value: openaiModels.enum["gpt-5.4-mini"],
  },
  {
    label: "GPT-5.4 Nano",
    value: openaiModels.enum["gpt-5.4-nano"],
  },
  {
    label: "GPT-5.2 Pro",
    value: openaiModels.enum["gpt-5.2-pro"],
  },
  {
    label: "GPT-5.2",
    value: openaiModels.enum["gpt-5.2"],
  },
  {
    label: "GPT-5.1",
    value: openaiModels.enum["gpt-5.1"],
  },
  {
    label: "GPT-4.1",
    value: openaiModels.enum["gpt-4.1"],
  },
  {
    label: "GPT-4.1 Mini",
    value: openaiModels.enum["gpt-4.1-mini"],
  },
  {
    label: "GPT-4o",
    value: openaiModels.enum["gpt-4o"],
  },
  {
    label: "GPT-4o Mini",
    value: openaiModels.enum["gpt-4o-mini"],
  },
]

export const openaiImageModels = z.enum([
  "gpt-image-2.6-sunburst",
  "gpt-image-2.6-flare",
  "gpt-image-2.5-sunburst",
  "gpt-image-2.5-flare",
  "gpt-image-2",
])
export type OpenAIImageModel = z.infer<typeof openaiImageModels>

export const openaiImageModelOptions: {
  label: string
  value: OpenAIImageModel
}[] = [
  {
    label: "GPT Image 2.6 Sunburst",
    value: openaiImageModels.enum["gpt-image-2.6-sunburst"],
  },
  {
    label: "GPT Image 2.6 Flare",
    value: openaiImageModels.enum["gpt-image-2.6-flare"],
  },
  {
    label: "GPT Image 2.5 Sunburst",
    value: openaiImageModels.enum["gpt-image-2.5-sunburst"],
  },
  {
    label: "GPT Image 2.5 Flare",
    value: openaiImageModels.enum["gpt-image-2.5-flare"],
  },
  {
    label: "GPT Image 2",
    value: openaiImageModels.enum["gpt-image-2"],
  },
]

// File transcription only; Live/Realtime models need a streaming session.
export const openaiTranscriptionModels = z.enum(["gpt-transcribe", "whisper-1"])
export type OpenAITranscriptionModel = z.infer<typeof openaiTranscriptionModels>

export const openaiTranscriptionModelOptions: {
  label: string
  value: OpenAITranscriptionModel
}[] = [
  {
    label: "GPT Transcribe",
    value: openaiTranscriptionModels.enum["gpt-transcribe"],
  },
  { label: "Whisper", value: openaiTranscriptionModels.enum["whisper-1"] },
]

export const openAITTSModelTypes = z.enum([
  "gpt-4o-mini-tts",
  "tts-1",
  "tts-1-hd",
])
export type OpenAITTSModelType = z.infer<typeof openAITTSModelTypes>

export const openAITTSVoiceTypes = z.enum([
  "alloy",
  "ash",
  "ballad",
  "coral",
  "echo",
  "fable",
  "onyx",
  "nova",
  "sage",
  "shimmer",
  "verse",
  "marin",
  "cedar",
])
export type OpenAITTSVoiceType = z.infer<typeof openAITTSVoiceTypes>

export const openAITTSModelOptions: {
  label: string
  value: OpenAITTSModelType
}[] = [
  {
    label: "GPT-4o mini TTS",
    value: openAITTSModelTypes.enum["gpt-4o-mini-tts"],
  },
  {
    label: "TTS-1",
    value: openAITTSModelTypes.enum["tts-1"],
  },
  {
    label: "TTS-1 HD",
    value: openAITTSModelTypes.enum["tts-1-hd"],
  },
]
