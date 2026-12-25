import { afterEach, describe, expect, test, vi } from "vitest"
import { aiPlatformPriceSuggestionService } from "../src/ai-platform/price-suggestion-service"
import type { PlatformAiCatalog } from "../src/ai-platform/types"
import { entriesFromCatalog } from "./helpers/ai-platform-entries"

vi.mock("../src/ai-platform/model-service", () => ({
  aiPlatformModelService: {
    listProvider: async ({ provider }: { provider: string }) =>
      entriesFromCatalog(catalog).filter(
        (entry) => entry.provider === provider,
      ),
  },
}))

const catalog: PlatformAiCatalog = {
  gemini: {
    chat: ["gemini-pro", "unknown"],
    embedding: ["embed", "gemini-embedding-001"],
    imageGenerate: ["image"],
    textToSpeech: ["voice"],
  },
  claude: { chat: ["claude-sonnet"] },
  openai: { chat: ["gpt-official"] },
  deepseek: { chat: ["deepseek-v4-flash", "deepseek-chat"] },
}

const source = (models: Record<string, unknown>, provider = "google") => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(Response.json({ [provider]: { models } }))
  vi.stubGlobal("fetch", fetcher)
  return fetcher
}
const lookup = () =>
  aiPlatformPriceSuggestionService.getPrices({
    provider: "gemini",
    scope: { kind: "platform" },
  })

afterEach(() => vi.unstubAllGlobals())

describe("AI Platform reference prices", () => {
  test("maps exact provider/model prices to micro-USD with source and retrieval time", async () => {
    const fetcher = source({
      "gemini-pro": { cost: { input: 1.75, output: 14 } },
      embed: { type: "embedding", cost: { input: 0.1 } },
      "gemini-embedding-001": { type: "embedding", cost: { input: 0.15 } },
    })
    const result = await lookup()
    expect(result.models[0]).toMatchObject({
      model: "gemini-pro",
      pricing: {
        type: "token",
        inputMicroUsdPer1M: 1_750_000,
        outputMicroUsdPer1M: 14_000_000,
      },
      tiered: false,
    })
    expect(
      result.models.find((entry) => entry.model === "embed"),
    ).toMatchObject({ pricing: null, blockedReason: "embeddingUsage" })
    expect(
      result.models.find((entry) => entry.model === "gemini-embedding-001"),
    ).toMatchObject({
      pricing: { type: "embedding", inputMicroUsdPer1M: 150_000 },
    })
    expect(result.sourceUrl).toBe("https://models.dev/api.json?type=all")
    expect(result.providerPricingUrl).toBe(
      "https://ai.google.dev/gemini-api/docs/pricing",
    )
    expect(Number.isNaN(Date.parse(result.fetchedAt))).toBe(false)
    expect(fetcher.mock.calls[0]?.[0]).toMatchObject({
      url: result.sourceUrl,
      cache: "no-store",
      redirect: "error",
    })
    expect(
      result.models.find((entry) => entry.model === "unknown")?.pricing,
    ).toBeNull()
  })

  test("blocks combined Gemini image output without guessing aliases or speech units", async () => {
    source({
      "gemini-pro-latest": { cost: { input: 1, output: 2 } },
      image: { type: "image", cost: { input: 1, output: 2 } },
      voice: { cost: { input: 1, output: 2 } },
    })
    const result = await lookup()
    expect(
      result.models
        .filter((entry) => entry.model !== "image")
        .every((entry) => entry.pricing === null),
    ).toBe(true)
    expect(
      result.models.find((entry) => entry.model === "image"),
    ).toMatchObject({ pricing: null, blockedReason: "imageUsage" })
  })

  test.each([
    { input: -1, output: 2 },
    { input: "1", output: 2 },
    { input: 1 },
    { input: 10_001, output: 2 },
    { input: 0.000_000_1, output: 2 },
  ])("rejects invalid, missing, oversized or unrepresentable costs: %j", async (cost) => {
    source({ "gemini-pro": { cost } })
    expect((await lookup()).models[0].pricing).toBeNull()
  })

  test("explicit zero stays valid; missing costs do not become free", async () => {
    source({ "gemini-pro": { cost: { input: 0, output: 0 } } })
    const result = await lookup()
    expect(result.models[0].pricing).toMatchObject({
      inputMicroUsdPer1M: 0,
      outputMicroUsdPer1M: 0,
    })
    expect(result.models[1].pricing).toBeNull()
  })

  test("reports context-tiered base rates for explicit review", async () => {
    source({
      "gemini-pro": {
        cost: { input: 1, output: 2, tiers: [{ input: 3, output: 4 }] },
      },
    })
    expect((await lookup()).models[0]).toMatchObject({
      tiered: true,
      pricing: { inputMicroUsdPer1M: 1_000_000 },
    })
  })

  test.each([
    ["claude", "anthropic", "claude-sonnet"],
    ["gemini", "google", "gemini-pro"],
  ] as const)("uses the direct %s provider, not a reseller's prices", async (provider, sourceProvider, model) => {
    source({ [model]: { cost: { input: 1, output: 2 } } }, sourceProvider)
    const result = await aiPlatformPriceSuggestionService.getPrices({
      scope: { kind: "platform" },
      provider,
    })
    expect(result.models[0]).toMatchObject({
      model,
      pricing: { type: "token" },
    })
  })

  test("surfaces unavailable/malformed sources instead of suggesting zero", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response("unavailable", { status: 503 }))
    vi.stubGlobal("fetch", fetcher)
    await expect(lookup()).rejects.toThrow("unavailable")
    fetcher.mockResolvedValue(new Response("not-json"))
    await expect(lookup()).rejects.toThrow()
    fetcher.mockResolvedValue(new Response("{}"))
    await expect(lookup()).rejects.toThrow()
  })

  test("bounds the upstream payload", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(" ".repeat(16 * 1024 * 1024 + 1))),
    )
    await expect(lookup()).rejects.toThrow("size limit")
  })
})

test("DeepSeek quotes the routed SKU for review and isolates invalid legacy ids", async () => {
  source(
    { "deepseek-flash": { cost: { input: 0.15, output: 0.6 } } },
    "deepseek",
  )
  const result = await aiPlatformPriceSuggestionService.getPrices({
    scope: { kind: "platform" },
    provider: "deepseek",
  })
  expect(result.models).toMatchObject([
    {
      model: "deepseek-v4-flash",
      resolvedModel: "deepseek-flash",
      pricing: null,
      conditions: ["peak"],
    },
    { model: "deepseek-chat", pricing: null, blockedReason: "modelReview" },
  ])
})
