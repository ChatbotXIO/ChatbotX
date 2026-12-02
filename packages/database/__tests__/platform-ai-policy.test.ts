import { defaultSpeechToTextModels } from "@chatbotx.io/flow-config"
import { describe, expect, it } from "vitest"
import { claudeModels } from "../src/partials/ai-models/claude"
import { deepseekModels } from "../src/partials/ai-models/deepseek"
import {
  geminiEmbeddingModels,
  geminiImageModels,
  geminiModels,
} from "../src/partials/ai-models/gemini"
import { museImageModels, museModels } from "../src/partials/ai-models/muse"
import {
  openAITTSModelTypes,
  openaiEmbeddingModels,
  openaiImageModels,
  openaiModels,
} from "../src/partials/ai-models/openai"
import { SAM_MODEL } from "../src/partials/ai-models/sam"
import {
  MUSE_TRANSCRIPTION_MODEL_ID,
  OPENAI_TRANSCRIPTION_MODEL,
} from "../src/partials/ai-models/speech"
import {
  isPlatformAiPolicyAllowed,
  platformAiCatalog,
  platformAiCatalogExclusions,
} from "../src/partials/platform-ai-catalog"
import { aiPlatformAgentProviders } from "../src/partials/platform-ai-credential"
import {
  platformAiPolicyRowSchema,
  platformAiPolicyRowsSchema,
} from "../src/partials/platform-ai-policy"

const enumModelsByProvider: Record<string, readonly string[]> = {
  openai: [
    ...openaiModels.options,
    ...openaiImageModels.options,
    ...openAITTSModelTypes.options,
    ...openaiEmbeddingModels.options,
    defaultSpeechToTextModels.openai,
  ],
  gemini: [
    ...geminiModels.options,
    ...geminiImageModels.options,
    ...geminiEmbeddingModels.options,
  ],
  claude: claudeModels.options,
  deepseek: deepseekModels.options,
  muse: [
    ...museModels.options,
    ...museImageModels.options,
    defaultSpeechToTextModels.muse,
    SAM_MODEL,
  ],
}

describe("platform AI policy row", () => {
  it("requires at least 1 except for embedding", () => {
    expect(
      platformAiPolicyRowSchema.safeParse({
        model: "gpt-5",
        capability: "chat",
        deductionMessages: 0,
      }).success,
    ).toBe(false)
    expect(
      platformAiPolicyRowSchema.safeParse({
        model: "text-embedding-ada-002",
        capability: "embedding",
        deductionMessages: 0,
      }).success,
    ).toBe(true)
    expect(
      platformAiPolicyRowSchema.safeParse({
        model: "gpt-5",
        capability: "chat",
        deductionMessages: 1.5,
      }).success,
    ).toBe(false)
  })

  it("rejects a duplicate (model, capability)", () => {
    const row = { model: "gpt-5", capability: "chat", deductionMessages: 2 }
    expect(platformAiPolicyRowsSchema.safeParse([row, row]).success).toBe(false)
    expect(
      platformAiPolicyRowsSchema.safeParse([
        row,
        { ...row, capability: "imageEdit" },
      ]).success,
    ).toBe(true)
  })
})

describe("platform AI catalog", () => {
  it("names the same speech models as flow-config", () => {
    expect(OPENAI_TRANSCRIPTION_MODEL).toBe(defaultSpeechToTextModels.openai)
    expect(MUSE_TRANSCRIPTION_MODEL_ID).toBe(defaultSpeechToTextModels.muse)
  })

  it("only names models that exist in the provider enums", () => {
    for (const entry of platformAiCatalog) {
      expect(enumModelsByProvider[entry.provider]).toContain(entry.model)
    }
  })

  it("covers every enum model of a platform provider or lists why not", () => {
    for (const provider of aiPlatformAgentProviders.options) {
      for (const model of enumModelsByProvider[provider] ?? []) {
        const inCatalog = platformAiCatalog.some(
          (entry) => entry.provider === provider && entry.model === model,
        )
        expect(
          inCatalog || model in platformAiCatalogExclusions,
          `${provider}/${model}`,
        ).toBe(true)
      }
    }
  })

  it("has no duplicate (provider, model, capability)", () => {
    const keys = platformAiCatalog.map(
      (entry) => `${entry.provider}:${entry.model}:${entry.capability}`,
    )
    expect(new Set(keys).size).toBe(keys.length)
  })

  it("never offers OpenRouter", () => {
    expect(
      platformAiCatalog.some(
        (entry) => (entry.provider as string) === "openrouter",
      ),
    ).toBe(false)
  })

  it("allows only catalog rows, and any TypeSafe model for routerEvaluation", () => {
    expect(
      isPlatformAiPolicyAllowed("openai", {
        model: "gpt-5",
        capability: "chat",
      }),
    ).toBe(true)
    expect(
      isPlatformAiPolicyAllowed("openai", {
        model: "gpt-5",
        capability: "embedding",
      }),
    ).toBe(false)
    expect(
      isPlatformAiPolicyAllowed("openai", {
        model: "text-embedding-3-small",
        capability: "embedding",
      }),
    ).toBe(false)
    expect(
      isPlatformAiPolicyAllowed("muse", {
        model: "sam-3.1",
        capability: "imageSegment",
      }),
    ).toBe(true)
    expect(
      isPlatformAiPolicyAllowed("typesafe", {
        model: "any-typesafe-model",
        capability: "routerEvaluation",
      }),
    ).toBe(true)
    expect(
      isPlatformAiPolicyAllowed("typesafe", {
        model: "gpt-5",
        capability: "chat",
      }),
    ).toBe(false)
  })
})
