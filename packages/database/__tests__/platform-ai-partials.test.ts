import { describe, expect, test } from "vitest"
import {
  AI_CREDIT_MARKUP_BPS_MAX,
  aiCreditMarkupBpsSchema,
  embeddingModelKey,
  embeddingModelOf,
  isPlatformAiEmbeddingProvider,
  PLATFORM_AI_MODELS_MAX,
  platformAiCredentialAadFor,
  platformAiCredentialSecretSchema,
  platformAiModelsSchema,
  platformAiPricingSchema,
  platformAiProviders,
} from "../src/partials/platform-ai"

const tokenModel = (model: string) => ({
  model,
  pricing: {
    type: "token" as const,
    inputMicroUsdPer1M: 150_000,
    outputMicroUsdPer1M: 600_000,
  },
})

test("embedding keys stay compatible with the stored vector sources", () => {
  const keys = platformAiProviders.options
    .filter(isPlatformAiEmbeddingProvider)
    .map((provider) => embeddingModelKey(provider, embeddingModelOf[provider]))
  expect(keys.sort()).toEqual([
    "gemini:gemini-embedding-001",
    "openai:text-embedding-ada-002",
  ])
})

describe("platformAiPricingSchema", () => {
  test("accepts the four pricing kinds", () => {
    for (const pricing of [
      { type: "token", inputMicroUsdPer1M: 2_000_000, outputMicroUsdPer1M: 0 },
      { type: "embedding", inputMicroUsdPer1M: 100_000 },
      { type: "perMinute", microUsdPerMinute: 4500 },
      { type: "perCall", microUsdPerCall: 50_000 },
    ]) {
      expect(platformAiPricingSchema.safeParse(pricing).success).toBe(true)
    }
  })

  test("rejects a negative, fractional or absurd price", () => {
    for (const pricing of [
      { type: "token", inputMicroUsdPer1M: -1, outputMicroUsdPer1M: 0 },
      { type: "embedding", inputMicroUsdPer1M: 1.5 },
      { type: "perMinute", microUsdPerMinute: -1 },
      { type: "perMinute", microUsdPerMinute: 0.2 },
      { type: "perMinute", microUsdPerMinute: 1_000_000_001 },
      { type: "perCall", microUsdPerCall: -10 },
      { type: "perCall", microUsdPerCall: 10_000_000_000 },
    ]) {
      expect(platformAiPricingSchema.safeParse(pricing).success).toBe(false)
    }
  })

  test("rejects fields of another pricing kind", () => {
    expect(
      platformAiPricingSchema.safeParse({
        type: "embedding",
        inputMicroUsdPer1M: 1,
        outputMicroUsdPer1M: 1,
      }).success,
    ).toBe(false)
  })
})

describe("platformAiModelsSchema", () => {
  test("accepts distinct models", () => {
    expect(
      platformAiModelsSchema.safeParse([tokenModel("a"), tokenModel("b")])
        .success,
    ).toBe(true)
  })

  test("rejects a duplicate model", () => {
    const result = platformAiModelsSchema.safeParse([
      tokenModel("gpt-5.4-mini"),
      tokenModel("gpt-5.4-mini"),
    ])
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.path).toEqual([1, "model"])
  })

  test(`rejects more than ${PLATFORM_AI_MODELS_MAX} models`, () => {
    const models = Array.from({ length: PLATFORM_AI_MODELS_MAX + 1 }, (_, i) =>
      tokenModel(`model-${i}`),
    )
    expect(platformAiModelsSchema.safeParse(models).success).toBe(false)
    expect(
      platformAiModelsSchema.safeParse(models.slice(0, PLATFORM_AI_MODELS_MAX))
        .success,
    ).toBe(true)
  })

  test("rejects a negative price inside a model", () => {
    expect(
      platformAiModelsSchema.safeParse([
        { model: "x", pricing: { type: "perCall", microUsdPerCall: -1 } },
      ]).success,
    ).toBe(false)
  })
})

describe("aiCreditMarkupBpsSchema", () => {
  test("bounds the markup to 0–1000%", () => {
    expect(aiCreditMarkupBpsSchema.safeParse(0).success).toBe(true)
    expect(
      aiCreditMarkupBpsSchema.safeParse(AI_CREDIT_MARKUP_BPS_MAX).success,
    ).toBe(true)
    expect(
      aiCreditMarkupBpsSchema.safeParse(AI_CREDIT_MARKUP_BPS_MAX + 1).success,
    ).toBe(false)
    expect(aiCreditMarkupBpsSchema.safeParse(-1).success).toBe(false)
  })
})

describe("platformAiCredentialSecretSchema", () => {
  test("holds only a non-blank apiKey", () => {
    expect(
      platformAiCredentialSecretSchema.safeParse({ apiKey: " sk-1 " }).data,
    ).toEqual({ apiKey: "sk-1" })
    expect(
      platformAiCredentialSecretSchema.safeParse({ apiKey: "  " }).success,
    ).toBe(false)
    expect(
      platformAiCredentialSecretSchema.safeParse({ apiKey: "k", extra: 1 })
        .success,
    ).toBe(false)
  })
})

describe("platformAiCredentialAadFor", () => {
  test("binds ChatbotX keys and reseller keys differently", () => {
    expect(
      platformAiCredentialAadFor({ userId: null, provider: "openai" }),
    ).toBe("platform-ai:openai")
    expect(
      platformAiCredentialAadFor({ userId: "42", provider: "claude" }),
    ).toBe("user-ai:42:claude")
  })
})
