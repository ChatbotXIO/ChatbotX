import { describe, expect, test } from "vitest"
import { z } from "zod"
import { providerSdkFactories } from "../src/core/factory"
import { postAiCatalog } from "../src/models/post-ai-catalog"
import type { AIProvider } from "../src/schemas/ai-model"
import { normalizeAIModelId } from "../src/server/factory"
import { answerAssistant } from "../src/server/services/post-studio/assistant"
import { researchTopic } from "../src/server/services/post-studio/research"
import { askForJson } from "../src/server/services/post-studio/shared"
import {
  MEDIUM_THINKING_HEADROOM_TOKENS,
  THINKING_HEADROOM_TOKENS,
} from "../src/server/services/translator"

/**
 * What Posts AI really sends to each provider, for every chat model the seller
 * can pick, through the same SDK factories the app uses. Nothing leaves the
 * machine: `fetch` records the request and answers 500. Pins the settings that
 * cost money or break an answer: a structured-output request, the token budget,
 * thinking turned down, no stored response, and one attempt only.
 */
const BUDGET = 800
/** A model that may still think gets room for it on top of the answer. */
const WITH_HEADROOM = BUDGET + THINKING_HEADROOM_TOKENS

type Sent = { body: Record<string, unknown>; url: string }

type Model = Parameters<typeof askForJson>[0]["model"]

/** A model of the app's own SDK factory whose `fetch` records and answers 500. */
const capture = (provider: AIProvider, modelId: string) => {
  const sent: Sent[] = []
  const fetch = (url: unknown, init?: RequestInit) => {
    sent.push({ body: JSON.parse(String(init?.body)), url: String(url) })
    return Promise.resolve(
      new Response(JSON.stringify({ error: { message: "down" } }), {
        headers: { "content-type": "application/json" },
        status: 500,
      }),
    )
  }
  const create = providerSdkFactories[provider] as unknown as (options: {
    apiKey: string
    fetch: typeof fetch
  }) => (id: string) => Model
  return {
    model: create({ apiKey: "test", fetch })(
      normalizeAIModelId(provider, modelId),
    ),
    sent,
  }
}

const send = async (provider: AIProvider, modelId: string) => {
  const { model, sent } = capture(provider, modelId)
  await expect(
    askForJson({
      maxOutputTokens: BUDGET,
      model,
      prompt: "Write a post.",
      schema: z.object({ text: z.string() }),
    }),
  ).rejects.toThrow()
  return sent
}

const modelsOf = (provider: AIProvider) =>
  postAiCatalog.chat[provider].models.map((option) => option.value)

/** OpenAI models that cannot stop thinking: the SDK sends their lowest level instead of `none`. */
const OPENAI_ALWAYS_THINKS = /^gpt-6(\.\d)?-astra$|^gpt-6\.[12]-sol$|-pro$/

describe("Posts AI requests per provider (no real call)", () => {
  test.each(modelsOf("openai"))("OpenAI %s", async (modelId) => {
    const sent = await send("openai", modelId)
    expect(sent).toHaveLength(1)
    const [request] = sent
    expect(request?.url).toBe("https://api.openai.com/v1/responses")
    expect(request?.body).toMatchObject({
      store: false,
      text: { format: { strict: true, type: "json_schema" } },
    })
    const effort = (request?.body.reasoning as { effort?: string } | undefined)
      ?.effort
    const budget = request?.body.max_output_tokens
    if (modelId.startsWith("gpt-4")) {
      expect(effort).toBeUndefined()
      expect(budget).toBe(BUDGET)
    } else if (modelId.endsWith("-pro")) {
      expect(effort).toBe("medium")
      expect(budget).toBe(BUDGET + MEDIUM_THINKING_HEADROOM_TOKENS)
    } else {
      expect(effort).toBe(OPENAI_ALWAYS_THINKS.test(modelId) ? "low" : "none")
      expect(budget).toBe(WITH_HEADROOM)
    }
  })

  test.each(modelsOf("deepseek"))("DeepSeek %s", async (modelId) => {
    const sent = await send("deepseek", modelId)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.url).toBe("https://api.deepseek.com/chat/completions")
    // DeepSeek has JSON mode only: the schema goes into the prompt, and the
    // V4 models think unless told not to (they then spend the whole budget).
    expect(sent[0]?.body).toMatchObject({
      max_tokens: BUDGET,
      response_format: { type: "json_object" },
      thinking: { type: "disabled" },
    })
  })

  test.each(modelsOf("claude"))("Claude %s", async (modelId) => {
    const sent = await send("claude", modelId)
    expect(sent).toHaveLength(1)
    const body = sent[0]?.body ?? {}
    expect(body).toMatchObject({
      max_tokens: WITH_HEADROOM,
      output_config: { format: { type: "json_schema" } },
    })
    const effort = (body.output_config as { effort?: string }).effort
    // Thinking is off, or at the lowest effort a model that always thinks takes.
    expect(
      (body.thinking as { type?: string } | undefined)?.type === "disabled" ||
        effort === "low",
    ).toBe(true)
  })

  test.each(modelsOf("gemini"))("Gemini %s", async (modelId) => {
    const sent = await send("gemini", modelId)
    expect(sent).toHaveLength(1)
    const config = sent[0]?.body.generationConfig as Record<string, unknown>
    expect(config).toMatchObject({
      maxOutputTokens: WITH_HEADROOM,
      responseMimeType: "application/json",
    })
    expect(config.responseJsonSchema).toBeDefined()
    expect(["minimal", "low"]).toContain(
      (config.thinkingConfig as { thinkingLevel?: string }).thinkingLevel,
    )
  })

  test.each(modelsOf("openrouter"))("OpenRouter %s", async (modelId) => {
    const sent = await send("openrouter", modelId)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.body).toMatchObject({
      max_tokens: modelId.startsWith("deepseek/") ? BUDGET : WITH_HEADROOM,
      response_format: { type: "json_schema" },
    })
    // Only DeepSeek routes can always stop thinking; others keep their default.
    expect(sent[0]?.body.reasoning).toEqual(
      modelId.startsWith("deepseek/") ? { effort: "none" } : undefined,
    )
  })

  test.each(modelsOf("muse"))("Muse %s", async (modelId) => {
    const sent = await send("muse", modelId)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.body).toMatchObject({
      reasoning_effort: "minimal",
      response_format: { type: "json_schema" },
    })
    // Muse's factory adds its own room for thinking, once.
    expect(sent[0]?.body.max_tokens).toBe(WITH_HEADROOM)
  })
})

describe("the assistant and web research (no real call)", () => {
  const noTools = {
    getPost: () => Promise.resolve(null),
    listDestinations: () => Promise.resolve([]),
    listPosts: () => Promise.resolve([]),
    proposeChange: () => Promise.resolve({ ok: true }),
    saveDraft: () => Promise.resolve({ socialPostId: "1" }),
  }

  test.each([
    ["openai", "gpt-5.4-mini", { store: false }],
    ["deepseek", "deepseek-v4-pro", { thinking: { type: "disabled" } }],
    ["claude", "claude-sonnet-4-6", { thinking: { type: "disabled" } }],
  ] as const)("the assistant on %s %s stores nothing and turns thinking down", async (provider, modelId, expected) => {
    const { model, sent } = capture(provider, modelId)
    await expect(
      answerAssistant({
        messages: [{ role: "user", text: "Plan my week" }],
        model,
        now: new Date("2026-12-15T00:00:00Z"),
        timezone: "Asia/Ho_Chi_Minh",
        tools: noTools as never,
      }),
    ).rejects.toThrow()
    expect(sent).toHaveLength(1)
    expect(sent[0]?.body).toMatchObject(expected)
  })

  test("web research with OpenAI stores nothing and leaves room for default thinking", async () => {
    const { model, sent } = capture("openai", "gpt-5.4-mini")
    await expect(
      researchTopic({
        language: null,
        model,
        provider: "openai",
        query: "salted coffee trend",
      }),
    ).rejects.toThrow()
    expect(sent).toHaveLength(1)
    expect(sent[0]?.body).toMatchObject({
      max_output_tokens: 1500 + MEDIUM_THINKING_HEADROOM_TOKENS,
      store: false,
    })
    expect(sent[0]?.body.reasoning).toBeUndefined()
  })
})
