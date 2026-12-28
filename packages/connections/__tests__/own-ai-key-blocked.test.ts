import { beforeEach, describe, expect, it, vi } from "vitest"

// The real `userQuotaService` runs here; only its database reads are doubles,
// so the owner lookup and the quota column are both covered.
const mocks = vi.hoisted(() => ({
  connectAndPersist: vi.fn(async (_input: unknown) => ({ id: "conn-1" })),
  findByProviderSourceId: vi.fn(),
  findQuota: vi.fn(),
  findWorkspace: vi.fn(),
  fromCredentials: vi.fn(async (_config: unknown) => ({
    authType: "secretText",
    secretText: "sk-live",
  })),
  isBillingEnabled: vi.fn(async () => true),
  kind: { value: "integration" },
  loadAuth: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: {
      userQuotaModel: { findFirst: mocks.findQuota },
      workspaceModel: { findFirst: mocks.findWorkspace },
    },
  },
}))

vi.mock("../../business/src/user/entitlements", () => ({
  isBillingEnabled: mocks.isBillingEnabled,
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  connectionRepository: {
    findByProviderSourceId: mocks.findByProviderSourceId,
  },
}))

vi.mock("@chatbotx.io/business/connection", () => ({
  isActiveConnectionStatus: (status: string) => status === "connected",
  resolveOwnerId: async () => "owner-1",
}))

vi.mock("@chatbotx.io/business/user", () => ({
  userService: { recordConnectionAuthorization: vi.fn() },
}))

vi.mock("../src/connect-session-flow", () => ({
  actorRefOf: vi.fn(),
  startSession: vi.fn(),
}))

vi.mock("../src/internal", () => ({
  assertNotManualTokenConnection: vi.fn(),
  connectAndPersist: mocks.connectAndPersist,
  findOrThrow: vi.fn(),
  isCredentialStrategy: () => true,
  parseConfig: (_fields: unknown, config: unknown) => config,
  providerFailureStatus: vi.fn(),
  resolveAdapter: () => ({
    provider: {
      configFields: [
        { name: "apiKey" },
        { name: "baseURL" },
        { name: "vendor" },
      ],
      describe: (auth: { baseURL?: string }) => ({
        displayName: "Provider",
        sourceId: auth.baseURL ?? "workspace",
      }),
      fromCredentials: mocks.fromCredentials,
      kind: mocks.kind.value,
      strategy: "api_key",
    },
    store: {
      configColumns: ["baseURL", "model"],
      loadAuthByForeignKey: mocks.loadAuth,
    },
  }),
  toConnectionProviderError: (error: unknown) => error,
}))

const { connectFromCredentials } = await import("../src/credentials")

const AI_PROVIDERS = [
  "claude",
  "deepseek",
  "elevenlabs",
  "gemini",
  "muse",
  "openai",
  "openaiCompatible",
  "openrouter",
  "seedance",
] as const

const connect = (
  provider: Parameters<typeof connectFromCredentials>[0]["provider"],
  allowUpdate = false,
) =>
  connectFromCredentials({
    allowUpdate,
    config: { apiKey: "sk-live" },
    provider,
    workspaceId: "ws-1",
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isBillingEnabled.mockResolvedValue(true)
  mocks.kind.value = "integration"
  mocks.findByProviderSourceId.mockResolvedValue(undefined)
  mocks.findWorkspace.mockImplementation(async ({ where }) =>
    where.id === "ws-1" ? { ownerId: "owner-1" } : undefined,
  )
  mocks.findQuota.mockImplementation(async ({ where }) =>
    where.userId === "owner-1" ? { ownAiKeysBlocked: true } : undefined,
  )
})

describe("connectFromCredentials when the owner's plan blocks own AI keys", () => {
  it.each(
    AI_PROVIDERS,
  )("refuses connecting %s before calling the provider", async (provider) => {
    await expect(connect(provider)).rejects.toMatchObject({
      code: "ownAiKeyBlocked",
      httpStatusCode: 403,
    })
    expect(mocks.fromCredentials).not.toHaveBeenCalled()
    expect(mocks.connectAndPersist).not.toHaveBeenCalled()
  })

  it.each(
    AI_PROVIDERS,
  )("refuses replacing the key of a connected %s", async (provider) => {
    mocks.findByProviderSourceId.mockResolvedValue({
      id: "conn-1",
      status: "connected",
    })
    await expect(connect(provider, true)).rejects.toMatchObject({
      code: "ownAiKeyBlocked",
    })
    expect(mocks.fromCredentials).not.toHaveBeenCalled()
    expect(mocks.connectAndPersist).not.toHaveBeenCalled()
  })

  it.each([
    ["telegram", "channel"],
    ["klaviyo", "integration"],
  ] as const)("still connects %s", async (provider, kind) => {
    mocks.kind.value = kind
    await expect(connect(provider)).resolves.toEqual({ id: "conn-1" })
  })
})

describe("a blocked owner resubmitting the key of a connected provider", () => {
  const BASE_URL = "https://ai.example.com/v1"
  const DESTINATIONS: Record<string, Record<string, unknown>> = {
    openaiCompatible: { baseURL: BASE_URL },
    seedance: { vendor: "evolink" },
  }

  const store = (
    provider: (typeof AI_PROVIDERS)[number],
    status = "connected",
  ) => {
    const sourceId = provider === "openaiCompatible" ? BASE_URL : "workspace"
    mocks.findByProviderSourceId.mockImplementation(async (key) =>
      key.workspaceId === "ws-1" &&
      key.provider === provider &&
      key.sourceId === sourceId
        ? { id: "conn-1", integrationId: "integration-1", status }
        : undefined,
    )
    mocks.loadAuth.mockImplementation(async (id, workspaceId) =>
      id === "integration-1" && workspaceId === "ws-1"
        ? {
            authType: "secretText",
            secretText: "sk-live",
            ...DESTINATIONS[provider],
          }
        : {},
    )
  }

  const resubmit = (
    provider: (typeof AI_PROVIDERS)[number],
    config: Record<string, unknown> = {},
    allowUpdate = true,
  ) =>
    connectFromCredentials({
      allowUpdate,
      config: {
        apiKey: "sk-live",
        model: "model-2",
        ...DESTINATIONS[provider],
        ...config,
      },
      provider,
      workspaceId: "ws-1",
    })

  const expectRefused = async (result: Promise<unknown>) => {
    await expect(result).rejects.toMatchObject({ code: "ownAiKeyBlocked" })
    expect(mocks.fromCredentials).not.toHaveBeenCalled()
    expect(mocks.connectAndPersist).not.toHaveBeenCalled()
  }

  it.each(AI_PROVIDERS)("can change the model of %s", async (provider) => {
    store(provider)
    await expect(resubmit(provider)).resolves.toEqual({ id: "conn-1" })
    expect(mocks.connectAndPersist).toHaveBeenCalledWith(
      expect.objectContaining({
        extraConfig: expect.objectContaining({ model: "model-2" }),
      }),
    )
  })

  it.each(AI_PROVIDERS)("cannot replace the key of %s", async (provider) => {
    store(provider)
    await expectRefused(resubmit(provider, { apiKey: "sk-new" }))
  })

  it("accepts the stored address written another way", async () => {
    store("openaiCompatible")
    await expect(
      resubmit("openaiCompatible", { baseURL: " HTTPS://AI.example.com/v1 " }),
    ).resolves.toEqual({ id: "conn-1" })
  })

  it("cannot send the key to a new address", async () => {
    store("openaiCompatible")
    await expectRefused(
      resubmit("openaiCompatible", { baseURL: "https://other.example.com/v1" }),
    )
  })

  it("compares the address the key is stored with, not the connection's id", async () => {
    store("openaiCompatible")
    mocks.loadAuth.mockResolvedValue({
      authType: "secretText",
      baseURL: "https://moved.example.com/v1",
      secretText: "sk-live",
    })
    await expectRefused(resubmit("openaiCompatible"))
  })

  it.each([
    ["byteplus", { vendor: "byteplus" }],
    ["the default vendor", { vendor: undefined }],
  ])("cannot send a Seedance key of another vendor to %s", async (_label, config) => {
    store("seedance")
    await expectRefused(resubmit("seedance", config))
  })

  it.each([
    "disconnected",
    "needs_reauth",
  ])("cannot revive a %s connection", async (status) => {
    store("openai", status)
    await expectRefused(resubmit("openai"))
  })

  it("cannot connect when there is no connection", async () => {
    await expectRefused(resubmit("openai"))
  })

  it("cannot resubmit through a fresh connect", async () => {
    store("openai")
    await expectRefused(resubmit("openai", {}, false))
  })

  it("is refused when the stored key cannot be read", async () => {
    store("openai")
    mocks.loadAuth.mockRejectedValue(new Error("no such row"))
    await expectRefused(resubmit("openai"))
  })
})

describe("connectFromCredentials when own AI keys are not blocked", () => {
  it.each([
    ["has no quota row", undefined],
    ["has a plan that allows them", { ownAiKeysBlocked: false }],
  ])("connects when the owner %s", async (_label, quota) => {
    mocks.findQuota.mockResolvedValue(quota)
    await expect(connect("openai")).resolves.toEqual({ id: "conn-1" })
    expect(mocks.fromCredentials).toHaveBeenCalledOnce()
  })

  it("connects when the deployment does not bill, whatever the row says", async () => {
    mocks.isBillingEnabled.mockResolvedValue(false)
    await expect(connect("openai")).resolves.toEqual({ id: "conn-1" })
  })
})
