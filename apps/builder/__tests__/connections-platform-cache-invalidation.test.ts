import { beforeEach, describe, expect, test, vi } from "vitest"

const invalidateAIIntegrationCache = vi.hoisted(() =>
  vi.fn(async () => undefined),
)
vi.mock("@chatbotx.io/ai/integration-cache", () => ({
  invalidateAIIntegrationCache,
}))

const { invalidateAiIntegrationCacheFor } = await import(
  "@/features/connections/lib/invalidate-ai-integration-cache"
)

beforeEach(() => vi.clearAllMocks())

describe("invalidateAiIntegrationCacheFor", () => {
  test.each([
    "openai",
    "gemini",
    "claude",
    "deepseek",
    "openrouter",
    "muse",
  ] as const)("clears the %s AI integration cache", async (provider) => {
    await invalidateAiIntegrationCacheFor("ws-1", provider)
    expect(invalidateAIIntegrationCache).toHaveBeenCalledWith("ws-1", provider)
  })

  test.each([
    "messenger",
    "whatsapp",
    "openaiCompatible",
    "mailchimp",
  ] as const)("leaves other caches alone for %s", async (provider) => {
    await invalidateAiIntegrationCacheFor("ws-1", provider)
    expect(invalidateAIIntegrationCache).not.toHaveBeenCalled()
  })

  test("BYOK → platform → BYOK clears the cache on each switch", async () => {
    for (let index = 0; index < 3; index++) {
      await invalidateAiIntegrationCacheFor("ws-1", "openai")
    }
    expect(invalidateAIIntegrationCache).toHaveBeenCalledTimes(3)
  })
})
