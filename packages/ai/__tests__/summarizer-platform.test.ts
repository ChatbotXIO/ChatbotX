import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  admitted: [] as string[],
}))

vi.mock("@chatbotx.io/business/ai-platform-credential", async (original) => ({
  ...(await original<object>()),
  admitPlatformCall: (grant: { provider: string }) => {
    state.admitted.push(grant.provider)
  },
}))

const platformRow = (provider: string) => ({
  id: `int-${provider}`,
  workspaceId: "ws-1",
  auth: { authType: "platformManaged" },
  credentialSource: "platform",
  platformGrant: {
    credentialKind: "agent",
    admissionKind: "llm",
    workspaceId: "ws-1",
    ownerId: "owner-1",
    provider,
    apiKey: `key-${provider}`,
  },
})

vi.mock("../src/server/runtime-integration", () => ({
  findRuntimeAIIntegration: async ({ provider }: { provider: string }) =>
    ["openai", "gemini", "claude"].includes(provider)
      ? platformRow(provider)
      : null,
}))
vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

const { summarizeConversation } = await import(
  "../src/server/services/summarizer"
)

const fetchMock = vi.fn(
  async () =>
    new Response(JSON.stringify({ error: { message: "bad" } }), {
      status: 400,
      headers: { "content-type": "application/json" },
    }),
)

beforeEach(() => {
  state.admitted = []
  fetchMock.mockClear()
  vi.stubGlobal("fetch", fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

describe("summarizeConversation with platform keys", () => {
  test("resolving three platform providers admits only the one called", async () => {
    await summarizeConversation({
      workspaceId: "ws-1",
      messages: [{ role: "user", content: "hello" }],
      existingSummary: "old",
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(state.admitted).toHaveLength(1)
    expect(["openai", "gemini", "claude"]).toContain(state.admitted[0])
  })
})
