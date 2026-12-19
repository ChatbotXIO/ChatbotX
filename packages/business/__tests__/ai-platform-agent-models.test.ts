// @vitest-environment node

/**
 * Phase 5: an AI Agent's model chain may hold `{ kind: "aiPlatform" }`.
 * Translation stays on the workspace's own keys (refused at the boundary),
 * and a template install keeps the entry (it references nothing to remap).
 */

import {
  aiAgentByokModelConfig,
  aiAgentProviderModels,
  isAiPlatformModelConfig,
} from "@chatbotx.io/database/partials"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  inserted: [] as Record<string, unknown>[],
}))

vi.mock("@chatbotx.io/database/client", () => ({ db: {} }))
vi.mock("@chatbotx.io/database/schema", () => ({ aiAgentModel: {} }))
vi.mock("@chatbotx.io/utils", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createId: () => "new-agent",
}))

const { aiAgentsAdapter } = await import("../src/template/adapters/ai-agents")

beforeEach(() => {
  vi.clearAllMocks()
  mocks.inserted.length = 0
})

describe("AI Agent model chain schema", () => {
  test("parses an AI Platform entry next to a provider entry", () => {
    const parsed = aiAgentProviderModels.parse([
      { kind: "aiPlatform", model: "" },
      { provider: "openai", model: "gpt-5.4-mini" },
    ])
    expect(parsed).toHaveLength(2)
    expect(parsed.map(isAiPlatformModelConfig)).toEqual([true, false])
  })

  test("translation's model config refuses AI Platform", () => {
    expect(
      aiAgentByokModelConfig.safeParse({ kind: "aiPlatform", model: "" })
        .success,
    ).toBe(false)
    expect(
      aiAgentByokModelConfig.safeParse({ provider: "openai", model: "gpt" })
        .success,
    ).toBe(true)
  })
})

describe("template install of an agent on AI Platform", () => {
  test("keeps the AI Platform entry, drops the OpenAI-compatible one with a warning", async () => {
    const warn = vi.fn()
    const ctx = {
      workspaceId: "ws-target",
      idMaps: {},
      warn,
      track: vi.fn(),
      tx: {
        insert: () => ({
          values: (row: Record<string, unknown>) => {
            mocks.inserted.push(row)
            return Promise.resolve()
          },
        }),
      },
    }

    await aiAgentsAdapter.insert(ctx as never, [
      {
        sourceId: "agent-src",
        name: "Agent",
        prompt: "Hi",
        messages: [],
        models: [
          { kind: "aiPlatform", model: "" },
          { kind: "openaiCompatible", integrationId: "int-1", model: "m" },
          { provider: "openai", model: "gpt-5.4-mini" },
        ],
        temperature: 0.4,
        maxOutputTokens: 1000,
        tools: [],
        isDefault: false,
        isRichResponse: false,
        webSearchAuthorizedDomains: [],
      } as never,
    ])

    expect(mocks.inserted[0]?.models).toEqual([
      { kind: "aiPlatform", model: "" },
      { provider: "openai", model: "gpt-5.4-mini" },
    ])
    expect(warn).toHaveBeenCalledTimes(1)
  })
})
