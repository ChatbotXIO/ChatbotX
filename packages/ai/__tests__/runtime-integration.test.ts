import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  cached: new Map<string, unknown>(),
  findFirstOpenai: vi.fn(),
  resolveGrant: vi.fn(),
  logProviderError: vi.fn(),
}))

vi.mock("@chatbotx.io/redis", async (original) => ({
  ...(await original<object>()),
  withCache: async (key: string, fn: () => Promise<unknown>) => {
    if (mocks.cached.has(key)) {
      return mocks.cached.get(key)
    }
    const value = await fn()
    mocks.cached.set(key, structuredClone(value))
    return value
  },
  invalidateCacheKeys: (keys: string[]) => {
    for (const key of keys) {
      mocks.cached.delete(key)
    }
    return Promise.resolve()
  },
}))
vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: {
      integrationOpenaiModel: { findFirst: mocks.findFirstOpenai },
      integrationGeminiModel: { findFirst: async () => undefined },
    },
  },
}))
vi.mock("@chatbotx.io/business", async (original) => ({
  ...(await original<object>()),
  aiPlatformCredentialService: {
    resolvePlatformLlmGrant: mocks.resolveGrant,
  },
  logProviderError: mocks.logProviderError,
}))

const {
  findAIIntegrationForDisplay,
  findRuntimeAIIntegration,
  listAIIntegrationsForDisplay,
  resolveRuntimeAIIntegration,
} = await import("../src/server/runtime-integration")
const { aiIntegrationService } = await import("../src/server/index")
const serverExports = await import("../src/server")

const grant = {
  credentialKind: "agent",
  admissionKind: "llm",
  workspaceId: "ws-1",
  ownerId: "owner-1",
  provider: "openai",
  apiKey: "sk-platform-secret",
} as const

const row = (auth: unknown) => ({
  id: "int-1",
  workspaceId: "ws-1",
  integrationId: "i-1",
  model: "gpt-x",
  autoReply: true,
  auth,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.cached.clear()
  mocks.logProviderError.mockResolvedValue(undefined)
})

describe("findRuntimeAIIntegration", () => {
  test("BYOK rows pass through unchanged, marked workspace", async () => {
    const byok = row({ authType: "secretText", secretText: "own" })
    mocks.findFirstOpenai.mockResolvedValue(byok)
    await expect(
      findRuntimeAIIntegration({ workspaceId: "ws-1", provider: "openai" }),
    ).resolves.toEqual({ ...byok, credentialSource: "workspace" })
    expect(mocks.resolveGrant).not.toHaveBeenCalled()
  })

  test("platform rows get an in-memory grant; the cache holds only the pointer", async () => {
    mocks.findFirstOpenai.mockResolvedValue(
      row({ authType: "platformManaged" }),
    )
    mocks.resolveGrant.mockResolvedValue({ ok: true, grant })

    const resolved = await findRuntimeAIIntegration({
      workspaceId: "ws-1",
      provider: "openai",
    })
    expect(resolved).toMatchObject({
      credentialSource: "platform",
      platformGrant: grant,
      auth: { authType: "platformManaged" },
    })
    const cache = JSON.stringify([...mocks.cached.values()])
    expect(cache).not.toContain("sk-platform-secret")
    expect(cache).not.toContain("platformGrant")
    expect(cache).toContain("platformManaged")
  })

  test("re-resolves the grant on every call", async () => {
    mocks.findFirstOpenai.mockResolvedValue(
      row({ authType: "platformManaged" }),
    )
    mocks.resolveGrant
      .mockResolvedValueOnce({ ok: true, grant })
      .mockResolvedValueOnce({ ok: false, reason: "disabled" })

    const lookup = { workspaceId: "ws-1", provider: "openai" }
    await expect(findRuntimeAIIntegration(lookup)).resolves.not.toBeNull()
    await expect(findRuntimeAIIntegration(lookup)).resolves.toBeNull()
    expect(mocks.findFirstOpenai).toHaveBeenCalledTimes(1)
    expect(mocks.resolveGrant).toHaveBeenCalledTimes(2)
  })

  test("an unavailable platform key is null plus an Error Log without the key", async () => {
    mocks.findFirstOpenai.mockResolvedValue(
      row({ authType: "platformManaged" }),
    )
    mocks.resolveGrant.mockResolvedValue({
      ok: false,
      reason: "credentialUnreadable",
    })

    await expect(
      resolveRuntimeAIIntegration({ workspaceId: "ws-1", provider: "openai" }),
    ).resolves.toEqual({
      status: "unavailable",
      reason: "credentialUnreadable",
    })
    expect(mocks.logProviderError).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "openai",
        workspaceId: "ws-1",
        error: expect.objectContaining({ reason: "credentialUnreadable" }),
      }),
    )
  })

  test("a missing row is missing, not unavailable", async () => {
    mocks.findFirstOpenai.mockResolvedValue(undefined)
    await expect(
      resolveRuntimeAIIntegration({ workspaceId: "ws-1", provider: "openai" }),
    ).resolves.toEqual({ status: "missing" })
  })

  test("aiIntegrationService.findBy is the runtime boundary", () => {
    expect(aiIntegrationService.findBy).toBe(findRuntimeAIIntegration)
  })

  test("raw readers are no longer exported from @chatbotx.io/ai/server", () => {
    expect(serverExports).not.toHaveProperty("getAIIntegrationInDB")
    expect(serverExports).not.toHaveProperty("getCachedAIIntegration")
  })
})

describe("display helpers", () => {
  test("never carry auth, and report the credential source", async () => {
    mocks.findFirstOpenai.mockResolvedValue(
      row({ authType: "platformManaged" }),
    )
    const display = await findAIIntegrationForDisplay({
      workspaceId: "ws-1",
      provider: "openai",
    })
    expect(display).not.toHaveProperty("auth")
    expect(display).toMatchObject({
      credentialSource: "platform",
      hasOwnKey: false,
      model: "gpt-x",
    })
    expect(mocks.resolveGrant).not.toHaveBeenCalled()
  })

  test("BYOK display flags the own key without exposing it", async () => {
    mocks.findFirstOpenai.mockResolvedValue(
      row({ authType: "secretText", secretText: "own-secret" }),
    )
    const list = await listAIIntegrationsForDisplay({
      workspaceId: "ws-1",
      providers: ["openai", "gemini"],
    })
    expect([...list.keys()]).toEqual(["openai"])
    expect(list.get("openai")).toMatchObject({
      credentialSource: "workspace",
      hasOwnKey: true,
    })
    expect(JSON.stringify([...list.values()])).not.toContain("own-secret")
  })
})
