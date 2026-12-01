import { generateText } from "ai"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findBy: vi.fn(),
  admitted: [] as string[],
}))

vi.mock("@chatbotx.io/business/ai-platform-credential", async (original) => ({
  ...(await original<object>()),
  admitPlatformCall: (grant: { provider: string }) => {
    mocks.admitted.push(grant.provider)
  },
}))
vi.mock("@chatbotx.io/ai/server", async (original) => ({
  ...(await original<typeof import("@chatbotx.io/ai/server")>()),
  aiIntegrationService: { findBy: mocks.findBy },
}))
vi.mock("../src/lib/logger", () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

const { createReplyModel } = await import("../src/lib/ai/reply-model")

const platformRow = (provider: string) => ({
  id: `int-${provider}`,
  workspaceId: "ws-1",
  autoReply: true,
  auth: { authType: "platformManaged" },
  credentialSource: "platform",
  platformGrant: {
    credentialKind: "agent",
    admissionKind: "llm",
    workspaceId: "ws-1",
    ownerId: "owner-1",
    provider,
    apiKey: `platform-${provider}`,
  },
})
const byokRow = (provider: string) => ({
  id: `int-${provider}`,
  workspaceId: "ws-1",
  autoReply: true,
  auth: { authType: "secretText", secretText: "own" },
  credentialSource: "workspace",
})

const fetchMock = vi.fn(
  async () => new Response(JSON.stringify({ error: {} }), { status: 400 }),
)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.admitted = []
  vi.stubGlobal("fetch", fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

describe("createReplyModel with the platform key", () => {
  test.each([
    ["openai", "webSearch"],
    ["gemini", "googleSearch"],
  ] as const)("%s: same { model, providerInstance } shape as BYOK, native %s included", async (provider, tool) => {
    for (const row of [platformRow(provider), byokRow(provider)]) {
      mocks.findBy.mockResolvedValueOnce(row)
      const result = await createReplyModel({
        providerInfo: { provider, model: "m-1" },
        workspaceId: "ws-1",
      })
      expect(result?.model).toBeDefined()
      expect(result?.providerInstance).toBeTypeOf("function")
      const tools = (result?.providerInstance as { tools?: object })?.tools
      expect(tools).toHaveProperty(tool)
    }
    expect(mocks.findBy).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      provider,
      autoReply: true,
    })
  })

  test("each HTTP request of the platform model is admitted exactly once", async () => {
    mocks.findBy.mockResolvedValue(platformRow("openai"))
    const result = await createReplyModel({
      providerInfo: { provider: "openai", model: "gpt-x" },
      workspaceId: "ws-1",
    })
    if (!result) {
      throw new Error("expected a model")
    }
    await generateText({
      model: result.model,
      prompt: "a",
      maxRetries: 0,
    }).catch(() => undefined)
    await generateText({
      model: result.model,
      prompt: "b",
      maxRetries: 0,
    }).catch(() => undefined)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(mocks.admitted).toEqual(["openai", "openai"])
  })

  test("an unavailable platform key is skipped like a missing integration", async () => {
    mocks.findBy.mockResolvedValue(null)
    await expect(
      createReplyModel({
        providerInfo: { provider: "claude", model: "m" },
        workspaceId: "ws-1",
      }),
    ).resolves.toBeNull()
  })
})
