import { POST_AI_IMAGE_MODELS } from "@chatbotx.io/business/social-post-ai/ai-choice"
import { aiAgentProviders } from "@chatbotx.io/database/partials"
import { describe, expect, test, vi } from "vitest"
import {
  geminiImageModels,
  museImageModels,
  openaiImageModels,
} from "../src/models"

vi.mock("@chatbotx.io/database/client", () => ({
  db: { query: {} },
}))

const { createAIImageModelInstance } = await import("../src/server/factory")

const integration = {
  auth: { authType: "secretText", secretText: "test-key" },
} as Parameters<typeof createAIImageModelInstance>[0]["model"]

const canCreateImages = (provider: string, modelId: string): boolean => {
  try {
    createAIImageModelInstance({ model: integration, modelId, provider })
    return true
  } catch {
    return false
  }
}

describe("POST_AI_IMAGE_MODELS", () => {
  test("lists exactly the providers createAIImageModelInstance can build an image model for (business cannot import it, so it is restated there)", () => {
    const drawing = aiAgentProviders.options.filter((provider) =>
      canCreateImages(provider, "any-image-model"),
    )

    expect(Object.keys(POST_AI_IMAGE_MODELS).sort()).toEqual(drawing.sort())
  })

  test("names a model of that provider's image model catalog", () => {
    expect(openaiImageModels.options).toContain(POST_AI_IMAGE_MODELS.openai)
    expect(geminiImageModels.options).toContain(POST_AI_IMAGE_MODELS.gemini)
    expect(museImageModels.options).toContain(POST_AI_IMAGE_MODELS.muse)
  })
})
