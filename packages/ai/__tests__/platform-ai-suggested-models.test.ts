import {
  embeddingModelOf,
  platformAiProviders,
} from "@chatbotx.io/database/partials"
import { describe, expect, test } from "vitest"
import {
  geminiEmbeddingModels,
  openaiEmbeddingModels,
  platformAiSuggestedModels,
} from "../src/models"

describe("platformAiSuggestedModels", () => {
  test("every provider has suggestions, each model listed once per provider", () => {
    for (const provider of platformAiProviders.options) {
      const models = platformAiSuggestedModels[provider].map(
        (suggestion) => suggestion.model,
      )
      expect(models.length).toBeGreaterThan(0)
      expect(new Set(models).size).toBe(models.length)
    }
  })

  test("embedding: exactly the model BYOK embeds with, one per embedding provider", () => {
    const embeddings = (
      provider: "openai" | "gemini" | "claude" | "deepseek",
    ) =>
      platformAiSuggestedModels[provider].filter((suggestion) =>
        suggestion.capabilities.includes("embedding"),
      )
    expect(embeddings("openai").map((entry) => entry.model)).toEqual([
      openaiEmbeddingModels.enum["text-embedding-ada-002"],
    ])
    expect(embeddings("gemini").map((entry) => entry.model)).toEqual([
      geminiEmbeddingModels.enum["gemini-embedding-001"],
    ])
    expect(embeddings("claude")).toEqual([])
    expect(embeddings("deepseek")).toEqual([])
    expect(embeddingModelOf.openai).toBe("text-embedding-ada-002")
    expect(embeddingModelOf.gemini).toBe("gemini-embedding-001")
  })

  test("an embedding suggestion is only an embedding and keeps its provider key", () => {
    for (const provider of platformAiProviders.options) {
      for (const suggestion of platformAiSuggestedModels[provider]) {
        if (suggestion.capabilities.includes("embedding")) {
          expect(suggestion.capabilities).toEqual(["embedding"])
          expect(suggestion.providerModel).toBe(suggestion.model)
        }
      }
    }
  })

  test("every suggestion has a name, a key and at least one capability", () => {
    for (const provider of platformAiProviders.options) {
      for (const suggestion of platformAiSuggestedModels[provider]) {
        expect(suggestion.name.length).toBeGreaterThan(0)
        expect(suggestion.providerModel.length).toBeGreaterThan(0)
        expect(suggestion.capabilities.length).toBeGreaterThan(0)
      }
    }
  })

  test("a model is only suggested as default for capabilities it has, and each capability has one default", () => {
    for (const provider of platformAiProviders.options) {
      const defaults = new Map<string, string>()
      for (const suggestion of platformAiSuggestedModels[provider]) {
        for (const capability of suggestion.suggestedDefaultFor ?? []) {
          expect(suggestion.capabilities).toContain(capability)
          expect(defaults.has(capability)).toBe(false)
          defaults.set(capability, suggestion.model)
        }
      }
    }
  })

  test("DeepSeek only chats", () => {
    for (const suggestion of platformAiSuggestedModels.deepseek) {
      expect(suggestion.capabilities).toEqual(["chat"])
    }
  })

  test("suggestions are not stale: none retires within the default window", () => {
    const horizon = Date.now() + 30 * 86_400_000
    for (const provider of platformAiProviders.options) {
      for (const suggestion of platformAiSuggestedModels[provider]) {
        if (suggestion.retiresAt) {
          expect(
            Date.parse(`${suggestion.retiresAt}T00:00:00Z`),
          ).toBeGreaterThan(horizon)
        }
      }
    }
  })
})
