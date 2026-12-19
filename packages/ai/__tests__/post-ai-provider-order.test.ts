import { POST_AI_PROVIDER_ORDER } from "@chatbotx.io/business/social-post-ai/ai-choice"
import { describe, expect, test } from "vitest"
import { aiChatProviders } from "../src/models/registry"

describe("POST_AI_PROVIDER_ORDER", () => {
  test("is the order the AI agent runtime tries providers in (business cannot import it, so it is restated there)", () => {
    expect(POST_AI_PROVIDER_ORDER).toEqual(
      aiChatProviders.map((entry) => entry.provider),
    )
  })
})
