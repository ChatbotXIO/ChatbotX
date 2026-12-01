import { describe, expect, test, vi } from "vitest"
import {
  aiChatProviders,
  claudeAnalyzeImageModelOptions,
  claudeModelOptions,
  claudeModels,
  deepseekModels,
  geminiAnalyzeImageModelOptions,
  geminiModelOptions,
  geminiModels,
  museAnalyzeImageModelOptions,
  museImageModelOptions,
  museImageModels,
  museModelOptions,
  museModels,
  openAITTSModelTypes,
  openaiAnalyzeImageModelOptions,
  openaiImageModelOptions,
  openaiImageModels,
  openaiModelOptions,
  openaiModels,
  openaiTranscriptionModelOptions,
  openaiTranscriptionModels,
  openrouterAnalyzeImageModelOptions,
  openrouterExtractFileModelOptions,
  openrouterModelOptions,
  openrouterModels,
} from "../src/models"

vi.mock("@chatbotx.io/database/client", () => ({
  db: { query: {} },
}))

const { createAIImageModelInstance, normalizeAIModelId } = await import(
  "../src/server/factory"
)

describe("AI model catalog", () => {
  test("removes excluded OpenAI models without substituting stored IDs", () => {
    const textModels = ["gpt-4", "gpt-4-turbo", "gpt-4.1-nano", "o4-mini"]
    const imageModels = ["gpt-image-1", "gpt-image-1.5", "gpt-image-1-mini"]

    for (const model of ["gpt-5", "gpt-5-mini", "gpt-5-nano", "gpt-5-pro"]) {
      textModels.push(model)
      const openrouterModel = `openai/${model}`
      expect(openrouterModels.safeParse(openrouterModel).success).toBe(false)
      for (const options of [
        openrouterModelOptions,
        openrouterAnalyzeImageModelOptions,
        openrouterExtractFileModelOptions,
      ]) {
        expect(options.map((option) => option.value)).not.toContain(
          openrouterModel,
        )
      }
      expect(normalizeAIModelId("openrouter", openrouterModel)).toBe(
        openrouterModel,
      )
    }

    for (const model of textModels) {
      expect(openaiModels.safeParse(model).success).toBe(false)
      expect(openaiModelOptions.map((option) => option.value)).not.toContain(
        model,
      )
      expect(
        openaiAnalyzeImageModelOptions.map((option) => option.value),
      ).not.toContain(model)
      expect(normalizeAIModelId("openai", model)).toBe(model)
    }
    for (const model of imageModels) {
      expect(openaiImageModels.safeParse(model).success).toBe(false)
      expect(
        openaiImageModelOptions.map((option) => option.value),
      ).not.toContain(model)
      expect(normalizeAIModelId("openai", model)).toBe(model)
    }
  })

  test("keeps the remaining deprecated OpenAI models available", () => {
    for (const model of [
      "gpt-4o",
      "gpt-4o-mini",
      "gpt-4.1",
      "gpt-4.1-mini",
      "gpt-5.1",
      "gpt-5.4-nano",
    ]) {
      expect(openaiModels.safeParse(model).success).toBe(true)
      expect(openaiModelOptions.map((option) => option.value)).toContain(model)
    }
    expect(openaiImageModels.safeParse("gpt-image-2").success).toBe(true)
    expect(openaiTranscriptionModels.safeParse("whisper-1").success).toBe(true)
    for (const model of ["tts-1", "tts-1-hd", "gpt-4o-mini-tts"]) {
      expect(openAITTSModelTypes.safeParse(model).success).toBe(true)
    }
  })

  test("keeps provider defaults valid", () => {
    const schemaByProvider = {
      openai: openaiModels,
      gemini: geminiModels,
      claude: claudeModels,
      deepseek: deepseekModels,
      openrouter: openrouterModels,
      muse: museModels,
    }

    for (const provider of aiChatProviders) {
      expect(
        schemaByProvider[provider.provider].safeParse(provider.defaultModel)
          .success,
      ).toBe(true)
    }
  })

  test("keeps option values valid", () => {
    const optionGroups = [
      { options: openaiModelOptions, schema: openaiModels },
      { options: openaiAnalyzeImageModelOptions, schema: openaiModels },
      { options: geminiModelOptions, schema: geminiModels },
      { options: geminiAnalyzeImageModelOptions, schema: geminiModels },
      { options: claudeModelOptions, schema: claudeModels },
      { options: claudeAnalyzeImageModelOptions, schema: claudeModels },
      { options: museModelOptions, schema: museModels },
      { options: museAnalyzeImageModelOptions, schema: museModels },
      { options: museImageModelOptions, schema: museImageModels },
      { options: openrouterModelOptions, schema: openrouterModels },
      { options: openrouterAnalyzeImageModelOptions, schema: openrouterModels },
      { options: openrouterExtractFileModelOptions, schema: openrouterModels },
      { options: openaiImageModelOptions, schema: openaiImageModels },
      {
        options: openaiTranscriptionModelOptions,
        schema: openaiTranscriptionModels,
      },
    ]

    for (const group of optionGroups) {
      for (const option of group.options) {
        expect(group.schema.safeParse(option.value).success).toBe(true)
      }
    }
  })

  test("does not accept retired or malformed native Claude model ids", () => {
    const retiredOrMalformedIds = [
      "claude-3-5-sonnet-20241022",
      "claude-3-5-haiku-20241022",
      "claude-3-opus-20240229",
      "claude-3-sonnet-20240229",
      "claude-3-haiku-20240307",
      "claude-opus-4.6",
      "claude-4.5-haiku-20251001",
      "claude-4.5-sonnet-20250929",
      "claude-4.5-opus-20251101",
    ]

    const exposedValues = [
      ...claudeModelOptions,
      ...claudeAnalyzeImageModelOptions,
    ].map((option) => option.value)

    for (const modelId of retiredOrMalformedIds) {
      expect(claudeModels.safeParse(modelId).success).toBe(false)
      expect(exposedValues).not.toContain(modelId)
    }
  })

  test("does not expose known stale model ids in OpenRouter pickers", () => {
    const exposedValues = [
      ...openrouterModelOptions,
      ...openrouterAnalyzeImageModelOptions,
      ...openrouterExtractFileModelOptions,
    ].map((option) => option.value)

    expect(exposedValues).not.toContain("anthropic/claude-3-5-sonnet")
    expect(exposedValues).not.toContain("anthropic/claude-3-5-haiku")
    expect(exposedValues).not.toContain("google/gemini-2.0-flash")
    expect(exposedValues).not.toContain(
      "meta-llama/llama-3.2-90b-vision-instruct",
    )
  })

  test("normalizes legacy provider model ids before runtime calls", () => {
    expect(normalizeAIModelId("claude", "claude-4.5-sonnet-20250929")).toBe(
      "claude-sonnet-5",
    )
    expect(normalizeAIModelId("claude", "claude-sonnet-4-5-20250929")).toBe(
      "claude-sonnet-5",
    )
    expect(
      normalizeAIModelId("openrouter", "anthropic/claude-3-5-sonnet"),
    ).toBe("anthropic/claude-sonnet-4.5")
    expect(() => normalizeAIModelId("deepseek", "deepseek-chat")).toThrow(
      "requires a mode-aware migration",
    )
    expect(normalizeAIModelId("deepseek", "deepseek-v4-flash")).toBe(
      "deepseek-flash",
    )
  })

  test("normalizes every safely migratable persisted model id", () => {
    const migrations = [
      ["claude", "claude-3-5-sonnet-20241022", "claude-sonnet-4-6"],
      ["claude", "claude-3-5-haiku-20241022", "claude-haiku-4-5-20251001"],
      ["claude", "claude-3-opus-20240229", "claude-opus-4-8"],
      ["gemini", "gemini-3-flash", "gemini-3.5-flash"],
      ["gemini", "gemini-2.5-flash-lite", "gemini-3.5-flash"],
      ["gemini", "gemini-2.5-flash", "gemini-3.5-flash"],
      ["gemini", "gemini-2.5-pro", "gemini-3.5-flash"],
      ["gemini", "gemini-3.1-flash-image-preview", "gemini-3.1-flash-image"],
      ["openrouter", "google/gemini-2.5-pro-preview", "google/gemini-2.5-pro"],
    ] as const

    for (const [provider, legacyId, canonicalId] of migrations) {
      expect(normalizeAIModelId(provider, legacyId)).toBe(canonicalId)
      expect(normalizeAIModelId(provider, canonicalId)).toBe(canonicalId)
    }
  })

  test("keeps newly exposed vision models capability-safe", () => {
    const openAIAnalyzeIds = openaiAnalyzeImageModelOptions.map(
      (option) => option.value,
    )
    const geminiAnalyzeIds = geminiAnalyzeImageModelOptions.map(
      (option) => option.value,
    )
    expect(openAIAnalyzeIds).toEqual(
      expect.arrayContaining(["gpt-6-astra", "gpt-6-sol", "gpt-6-luna"]),
    )
    expect(geminiAnalyzeIds).toEqual(
      expect.arrayContaining([
        "gemini-3.8-flash",
        "gemini-3.7-flash",
        "gemini-3.6-flash",
      ]),
    )
  })

  test("creates an image model for every newly exposed OpenAI image id", () => {
    const integration = {
      auth: { authType: "secretText", secretText: "test-key" },
    } as Parameters<typeof createAIImageModelInstance>[0]["model"]

    for (const modelId of openaiImageModels.options) {
      expect(
        createAIImageModelInstance({
          model: integration,
          modelId,
          provider: "openai",
        }),
      ).toMatchObject({ modelId })
    }
  })

  test("creates a Muse image model through the openai-compatible imageModel()", () => {
    const integration = {
      auth: { authType: "secretText", secretText: "test-key" },
    } as Parameters<typeof createAIImageModelInstance>[0]["model"]

    const model = createAIImageModelInstance({
      model: integration,
      modelId: "muse-image-1.0",
      provider: "muse",
    })

    expect(model).toMatchObject({ modelId: "muse-image-1.0" })
  })
})
