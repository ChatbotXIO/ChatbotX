import {
  claudeAnalyzeImageModelOptions,
  claudeModelOptions,
  claudeModels,
} from "./ai-models/claude"
import { deepseekModelOptions, deepseekModels } from "./ai-models/deepseek"
import {
  geminiAnalyzeImageModelOptions,
  geminiEmbeddingModels,
  geminiImageModelOptions,
  geminiImageModels,
  geminiModelOptions,
  geminiModels,
} from "./ai-models/gemini"
import {
  museAnalyzeImageModelOptions,
  museImageModelOptions,
  museImageModels,
  museModelOptions,
  museModels,
} from "./ai-models/muse"
import {
  openAITTSModelOptions,
  openAITTSModelTypes,
  openaiAnalyzeImageModelOptions,
  openaiEmbeddingModels,
  openaiImageModelOptions,
  openaiImageModels,
  openaiModelOptions,
  openaiModels,
} from "./ai-models/openai"
import { SAM_MODEL } from "./ai-models/sam"
import {
  MUSE_TRANSCRIPTION_MODEL_ID,
  OPENAI_TRANSCRIPTION_MODEL,
} from "./ai-models/speech"
import type {
  AiPlatformAgentProvider,
  AiPlatformCredentialProvider,
} from "./platform-ai-credential"
import type { PlatformAiCapability } from "./platform-ai-policy"

/**
 * The editors a catalog model may show up in. A chat model only appears in
 * Analyze Image when the project supports vision for it.
 */
export type PlatformAiEntryPoint =
  | "aiAgent"
  | "generateText"
  | "extractData"
  | "analyzeImage"
  | "generateImage"
  | "editImage"
  | "speechToText"
  | "textToSpeech"
  | "segmentImage"
  | "embedding"
  | "aiRouter"

export type PlatformAiCatalogEntry = {
  provider: AiPlatformAgentProvider
  model: string
  label: string
  capability: PlatformAiCapability
  entryPoints: readonly PlatformAiEntryPoint[]
}

/**
 * Models in a provider's enum deliberately NOT offered on the platform key,
 * with the reason. The catalog test fails when an enum model is neither in
 * the catalog nor listed here.
 */
export const platformAiCatalogExclusions: Readonly<Record<string, string>> = {
  "deepseek-v4-flash": "legacy ID, normalized to deepseek-flash",
  "text-embedding-3-small":
    "not used at runtime (resolver pins text-embedding-ada-002); needs a vector migration first",
}

/**
 * The one embedding model each provider serves AI Files with. Both write
 * 1536-dim vectors into the same column, so the resolver pins one model per
 * provider. Shared by the runtime resolver (`packages/ai`) and the create-time
 * policy check (`packages/business`) so they cannot drift apart.
 */
export const knowledgeEmbeddingModelByProvider = {
  openai: openaiEmbeddingModels.enum["text-embedding-ada-002"],
  gemini: geminiEmbeddingModels.enum["gemini-embedding-001"],
} as const

type LabeledOption = { label: string; value: string }

const labelFrom = (options: readonly LabeledOption[], model: string): string =>
  options.find((option) => option.value === model)?.label ?? model

const optionRank = (options: readonly LabeledOption[], model: string) => {
  const index = options.findIndex((option) => option.value === model)
  return index === -1 ? Number.MAX_SAFE_INTEGER : index
}

const chatEntries = (
  provider: AiPlatformAgentProvider,
  models: readonly string[],
  options: readonly LabeledOption[],
  analyzeImageOptions: readonly LabeledOption[],
): PlatformAiCatalogEntry[] =>
  // Same order as the provider's model dropdown (newest first); a model the
  // dropdown does not list goes last, in enum order.
  [...models]
    .filter((model) => !(model in platformAiCatalogExclusions))
    .sort((a, b) => optionRank(options, a) - optionRank(options, b))
    .map((model) => ({
      provider,
      model,
      label: labelFrom(options, model),
      capability: "chat",
      entryPoints: [
        "aiAgent",
        "generateText",
        "extractData",
        ...(analyzeImageOptions.some((option) => option.value === model)
          ? (["analyzeImage"] as const)
          : []),
      ],
    }))

const imageEntries = (
  provider: AiPlatformAgentProvider,
  models: readonly string[],
  options: readonly LabeledOption[],
): PlatformAiCatalogEntry[] =>
  models.flatMap((model) => [
    {
      provider,
      model,
      label: labelFrom(options, model),
      capability: "imageGenerate" as const,
      entryPoints: ["generateImage"] as const,
    },
    {
      provider,
      model,
      label: labelFrom(options, model),
      capability: "imageEdit" as const,
      entryPoints: ["editImage"] as const,
    },
  ])

const single = (
  provider: AiPlatformAgentProvider,
  model: string,
  capability: PlatformAiCapability,
  entryPoint: PlatformAiEntryPoint,
  label: string = model,
): PlatformAiCatalogEntry => ({
  provider,
  model,
  label,
  capability,
  entryPoints: [entryPoint],
})

/**
 * Server-owned catalog of every (provider, model, capability) a platform key
 * may serve, built from the provider model enums — never retyped. Admins only
 * switch rows on and set a deduction; they never type an AI Agent model ID.
 * TypeSafe (AI Router) has no static catalog: its model IDs are entered by
 * the admin (see `platformAiManualModelProviders`). OpenRouter is not a
 * platform-key provider.
 */
export const platformAiCatalog: readonly PlatformAiCatalogEntry[] = [
  ...chatEntries(
    "openai",
    openaiModels.options,
    openaiModelOptions,
    openaiAnalyzeImageModelOptions,
  ),
  ...imageEntries("openai", openaiImageModels.options, openaiImageModelOptions),
  single(
    "openai",
    OPENAI_TRANSCRIPTION_MODEL,
    "speechToText",
    "speechToText",
    "Whisper",
  ),
  ...openAITTSModelTypes.options.map((model) =>
    single(
      "openai",
      model,
      "textToSpeech",
      "textToSpeech",
      labelFrom(openAITTSModelOptions, model),
    ),
  ),
  ...openaiEmbeddingModels.options
    .filter((model) => !(model in platformAiCatalogExclusions))
    .map((model) => single("openai", model, "embedding", "embedding")),
  ...chatEntries(
    "gemini",
    geminiModels.options,
    geminiModelOptions,
    geminiAnalyzeImageModelOptions,
  ),
  ...imageEntries("gemini", geminiImageModels.options, geminiImageModelOptions),
  ...geminiEmbeddingModels.options.map((model) =>
    single("gemini", model, "embedding", "embedding"),
  ),
  ...chatEntries(
    "claude",
    claudeModels.options,
    claudeModelOptions,
    claudeAnalyzeImageModelOptions,
  ),
  ...chatEntries("deepseek", deepseekModels.options, deepseekModelOptions, []),
  ...chatEntries(
    "muse",
    museModels.options,
    museModelOptions,
    museAnalyzeImageModelOptions,
  ),
  ...imageEntries("muse", museImageModels.options, museImageModelOptions),
  single(
    "muse",
    MUSE_TRANSCRIPTION_MODEL_ID,
    "speechToText",
    "speechToText",
    "Muse Voice Transcribe 1.0",
  ),
  single("muse", SAM_MODEL, "imageSegment", "segmentImage", "SAM 3.1"),
]

/**
 * Providers whose policy takes admin-entered model IDs (no static catalog),
 * and the one capability those rows may have.
 */
export const platformAiManualModelProviders: Readonly<
  Partial<Record<AiPlatformCredentialProvider, PlatformAiCapability>>
> = { typesafe: "routerEvaluation" }

/**
 * Models offered as ready-made (off) rows for a manual-model provider, so the
 * admin only switches them on; any other model ID can still be added by hand.
 */
export const platformAiSuggestedManualModels: Readonly<
  Partial<Record<AiPlatformCredentialProvider, readonly string[]>>
> = { typesafe: ["jev-1.13.0", "jev-1.14.0"] }

export const platformAiCatalogFor = (
  provider: AiPlatformCredentialProvider,
): PlatformAiCatalogEntry[] =>
  platformAiCatalog.filter((entry) => entry.provider === provider)

/**
 * Whether a policy row is allowed for this credential's provider: a catalog
 * entry, or any model ID with the provider's manual capability.
 */
export const isPlatformAiPolicyAllowed = (
  provider: AiPlatformCredentialProvider,
  row: { model: string; capability: PlatformAiCapability },
): boolean => {
  const manual = platformAiManualModelProviders[provider]
  if (manual) {
    return row.capability === manual
  }
  return platformAiCatalog.some(
    (entry) =>
      entry.provider === provider &&
      entry.model === row.model &&
      entry.capability === row.capability,
  )
}
