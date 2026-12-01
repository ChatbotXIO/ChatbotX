import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  acceptPlatformConnection: vi.fn(),
  recordPlatformOptIn: vi.fn(async () => undefined),
  recordConnectionAuthorization: vi.fn(async () => undefined),
  findByProviderSourceId: vi.fn(),
  connectAndPersist: vi.fn(
    async (input: { auth: unknown; extraConfig: Record<string, unknown> }) => ({
      id: "conn-1",
      status: "connected",
      ...input,
    }),
  ),
  admit: vi.fn(),
  verifyAiProviderApiKey: vi.fn(async () => "valid"),
}))

vi.mock("@chatbotx.io/business", async (original) => ({
  ...(await original<object>()),
  aiPlatformCredentialService: {
    acceptPlatformConnection: mocks.acceptPlatformConnection,
    recordPlatformOptIn: mocks.recordPlatformOptIn,
  },
  userService: {
    recordConnectionAuthorization: mocks.recordConnectionAuthorization,
  },
}))
vi.mock("@chatbotx.io/business/ai-platform-credential", async (original) => ({
  ...(await original<object>()),
  admitPlatformCall: mocks.admit,
}))
vi.mock("@chatbotx.io/business/connection", async (original) => ({
  ...(await original<object>()),
  resolveOwnerId: async () => undefined,
}))
vi.mock("@chatbotx.io/database/repositories", async (original) => ({
  ...(await original<object>()),
  connectionRepository: {
    findByProviderSourceId: mocks.findByProviderSourceId,
  },
}))
vi.mock("../src/internal", async (original) => {
  const actual = await original<typeof import("../src/internal")>()
  return { ...actual, connectAndPersist: mocks.connectAndPersist }
})
vi.mock("../../business/src/integration-ai-provider/verify", () => ({
  verifyAiProviderApiKey: mocks.verifyAiProviderApiKey,
}))

const { connectFromCredentials } = await import("../src/credentials")
const { ChatbotXException } = await import("@chatbotx.io/business/errors")

const fetchMock = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findByProviderSourceId.mockResolvedValue(undefined)
  mocks.acceptPlatformConnection.mockResolvedValue({})
  vi.stubGlobal("fetch", fetchMock)
})

const platformConfig = {
  credentialSource: "platform",
  acceptedPlatformKey: true,
  model: "gpt-5.4-mini",
  temperature: 0.4,
  maxOutputTokens: 800,
}

describe("connectFromCredentials with credentialSource platform", () => {
  it("stores the model the service picks when the caller sent none", async () => {
    mocks.acceptPlatformConnection.mockResolvedValue({
      defaultModel: "gpt-6-luna",
    })
    await connectFromCredentials({
      workspaceId: "ws-1",
      provider: "openai",
      config: {
        credentialSource: "platform",
        acceptedPlatformKey: true,
        temperature: 0.4,
        maxOutputTokens: 800,
      },
      actorUserId: "user-1",
    })
    expect(mocks.connectAndPersist.mock.calls[0]?.[0]?.extraConfig).toEqual({
      model: "gpt-6-luna",
      temperature: 0.4,
      maxOutputTokens: 800,
    })
  })

  it("(a) stores only the platformManaged pointer and keeps model/token config like BYOK", async () => {
    await connectFromCredentials({
      workspaceId: "ws-1",
      provider: "openai",
      config: platformConfig,
      actorUserId: "user-1",
    })
    const persisted = mocks.connectAndPersist.mock.calls[0]?.[0]
    expect(persisted?.auth).toEqual({ authType: "platformManaged" })
    expect(persisted?.extraConfig).toEqual({
      model: "gpt-5.4-mini",
      temperature: 0.4,
      maxOutputTokens: 800,
    })
    // The configured model goes to the save-time model gate.
    expect(mocks.acceptPlatformConnection).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      provider: "openai",
      acceptedPlatformKey: true,
      model: "gpt-5.4-mini",
    })
    expect(mocks.recordPlatformOptIn).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        actorUserId: "user-1",
        provider: "openai",
      }),
    )
    // Never backed up: not a channel and no key.
    expect(mocks.recordConnectionAuthorization).not.toHaveBeenCalled()
  })

  it.each([
    ["gate off / not configured", "aiPlatformUnavailable"],
    ["provider disabled", "aiPlatformUnavailable"],
    ["not confirmed", "aiPlatformKeyNotConfirmed"],
  ])("(b) %s blocks the connect and writes nothing", async (_label, code) => {
    mocks.acceptPlatformConnection.mockRejectedValue(
      new ChatbotXException(
        "blocked",
        code,
        code === "aiPlatformUnavailable" ? 409 : 422,
      ),
    )
    await expect(
      connectFromCredentials({
        workspaceId: "ws-1",
        provider: "openai",
        config: platformConfig,
      }),
    ).rejects.toMatchObject({ code })
    expect(mocks.connectAndPersist).not.toHaveBeenCalled()
    expect(mocks.recordPlatformOptIn).not.toHaveBeenCalled()
  })

  it("(c) PATCH BYOK → platform overwrites the stored key", async () => {
    const existing = {
      id: "conn-1",
      status: "connected",
      integrationId: "int-1",
    }
    mocks.findByProviderSourceId.mockResolvedValue(existing)
    await connectFromCredentials({
      workspaceId: "ws-1",
      provider: "openai",
      config: { credentialSource: "platform", acceptedPlatformKey: true },
      allowUpdate: true,
    })
    const persisted = mocks.connectAndPersist.mock.calls[0]?.[0] as {
      auth: unknown
      existing: unknown
      extraConfig: Record<string, unknown>
    }
    expect(persisted.existing).toBe(existing)
    expect(persisted.auth).toEqual({ authType: "platformManaged" })
    expect(JSON.stringify(persisted.auth)).not.toContain("secretText")
    // No model/token in the request: the stored values are left as they are.
    expect(persisted.extraConfig).toEqual({})
  })

  it("(d) runs no admission and sends no request to the provider", async () => {
    await connectFromCredentials({
      workspaceId: "ws-1",
      provider: "gemini",
      config: platformConfig,
    })
    expect(mocks.admit).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("BYOK connect never touches the platform gate", async () => {
    await connectFromCredentials({
      workspaceId: "ws-1",
      provider: "openai",
      config: { apiKey: "sk-own" },
    })
    expect(mocks.acceptPlatformConnection).not.toHaveBeenCalled()
    expect(mocks.connectAndPersist.mock.calls[0]?.[0]?.auth).toEqual({
      authType: "secretText",
      secretText: "sk-own",
    })
  })
})
