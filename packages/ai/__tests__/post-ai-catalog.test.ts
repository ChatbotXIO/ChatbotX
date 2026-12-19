import { POST_AI_IMAGE_MODELS } from "@chatbotx.io/business/social-post-ai/ai-choice"
import { aiAgentProviders } from "@chatbotx.io/database/partials"
import { aiTextToSpeechModelTypes } from "@chatbotx.io/flow-config"
import { describe, expect, test } from "vitest"
import { aiChatProviders, postAiCatalog } from "../src/models"

describe("postAiCatalog (the model lists business receives instead of restating them)", () => {
  test("has every provider, with the chat models of the AI agent catalog", () => {
    expect(Object.keys(postAiCatalog.chat).sort()).toEqual(
      [...aiAgentProviders.options].sort(),
    )
    for (const entry of aiChatProviders) {
      expect(postAiCatalog.chat[entry.provider].models).toBe(entry.modelOptions)
    }
  })

  test("offers an image model list to exactly the providers business says can draw, each containing its default image model", () => {
    expect(Object.keys(postAiCatalog.image).sort()).toEqual(
      Object.keys(POST_AI_IMAGE_MODELS).sort(),
    )
    for (const [provider, defaultModel] of Object.entries(
      POST_AI_IMAGE_MODELS,
    )) {
      const values = postAiCatalog.image[
        provider as keyof typeof postAiCatalog.image
      ]?.map((model) => model.value)
      expect(values).toContain(defaultModel)
    }
  })

  test("offers the three text-to-speech models the flow step supports", () => {
    expect(
      postAiCatalog.voiceModels.map((model) => model.value).sort(),
    ).toEqual([...aiTextToSpeechModelTypes.options].sort())
  })
})
