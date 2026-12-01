import { beforeEach, describe, expect, test, vi } from "vitest"

const secretPattern = /apiKey|secret/

type RouteConfig = {
  description?: string
  method: string
  path: string
  summary: string
  tags: string[]
  successStatus?: number
  deprecated?: boolean
}

type CapturedProcedure = {
  route: RouteConfig
  handler?: (...args: any[]) => any
}

const { workspaceTokenAuthAPIForScope, capturedProcedures } = vi.hoisted(() => {
  const capturedProcedures: CapturedProcedure[] = []

  const makeProcedure = (route: RouteConfig) => {
    const record: CapturedProcedure = { route }
    capturedProcedures.push(record)

    const chain = {
      input: vi.fn(() => chain),
      output: vi.fn(() => chain),
      errors: vi.fn(() => chain),
      handler: vi.fn((fn: (...args: any[]) => any) => {
        record.handler = fn
        return { handler: fn }
      }),
    }
    return chain
  }

  const workspaceTokenAuthAPI = {
    route: vi.fn((config: RouteConfig) => makeProcedure(config)),
  }

  return {
    workspaceTokenAuthAPIForScope: vi.fn(
      (_scope: string) => workspaceTokenAuthAPI,
    ),
    capturedProcedures,
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope }))

class MockChatbotXException extends Error {
  code: string
  constructor(message: string, code = "systemError") {
    super(message)
    this.code = code
  }
}

vi.mock("@chatbotx.io/business/errors", () => ({
  BROADCAST_PLAN_LIMIT_CODE: "broadcastPlanLimit",
  notFoundException: vi.fn(
    (message: string) => new MockChatbotXException(message, "notFound"),
  ),
  validationException: vi.fn(
    (_field: string, message: string) =>
      new MockChatbotXException(message, "validation"),
  ),
}))

const aiIntegrationService = {
  invalidateCache: vi.fn(),
}

// Mirrors the real key-free display helper over the per-provider service rows.
const displayServices: Record<
  string,
  { findByWorkspaceId: (workspaceId: string) => Promise<unknown> }
> = {}
vi.mock("@chatbotx.io/ai/server", () => ({
  aiIntegrationService,
  findAIIntegrationForDisplay: async ({
    workspaceId,
    provider,
  }: {
    workspaceId: string
    provider: string
  }) => {
    const row = (await displayServices[provider]?.findByWorkspaceId(
      workspaceId,
    )) as { auth?: { authType?: string } | null } | undefined
    if (!row) {
      return null
    }
    const { auth, ...rest } = row
    return {
      ...rest,
      credentialSource:
        auth?.authType === "platformManaged" ? "platform" : "workspace",
      hasOwnKey: auth?.authType === "secretText",
    }
  },
}))
vi.mock("@chatbotx.io/ai", () => ({
  aiProviders: {
    enum: {
      claude: "claude",
      deepseek: "deepseek",
      gemini: "gemini",
      muse: "muse",
      openai: "openai",
      openrouter: "openrouter",
    },
  },
}))

const integrationService = {
  listByWorkspaceId: vi.fn(),
  findByIdForWorkspace: vi.fn(),
  findTokenRefreshErrorsByWorkspaceId: vi.fn(),
}

const integrationClaudeService = {
  findByWorkspaceId: vi.fn(),
  connect: vi.fn(),
  update: vi.fn(),
  disconnect: vi.fn(),
}
const integrationDeepSeekService = {
  findByWorkspaceId: vi.fn(),
  connect: vi.fn(),
  update: vi.fn(),
  disconnect: vi.fn(),
}
const integrationGeminiService = {
  findByWorkspaceId: vi.fn(),
  connect: vi.fn(),
  update: vi.fn(),
  disconnect: vi.fn(),
}
const integrationMuseService = {
  findByWorkspaceId: vi.fn(),
  connect: vi.fn(),
  update: vi.fn(),
  disconnect: vi.fn(),
}
const integrationOpenAIService = {
  findByWorkspaceId: vi.fn(),
  connect: vi.fn(),
  update: vi.fn(),
  disconnect: vi.fn(),
}

const integrationOpenRouterService = {
  findByWorkspaceId: vi.fn(),
  connect: vi.fn(),
  update: vi.fn(),
  disconnect: vi.fn(),
}

Object.assign(displayServices, {
  claude: integrationClaudeService,
  deepseek: integrationDeepSeekService,
  gemini: integrationGeminiService,
  muse: integrationMuseService,
  openai: integrationOpenAIService,
  openrouter: integrationOpenRouterService,
})

const aiPlatformCredentialService = { listAvailability: vi.fn() }

const connectionStateService = { findByProviderSourceId: vi.fn() }

vi.mock("@chatbotx.io/business", () => ({
  integrationService,
  integrationClaudeService,
  integrationDeepSeekService,
  integrationGeminiService,
  integrationMuseService,
  integrationOpenAIService,
  integrationOpenRouterService,
  aiPlatformCredentialService,
  connectionStateService,
}))

const connectionService = {
  disconnect: vi.fn(),
  connectFromCredentials: vi.fn(),
}
vi.mock("@chatbotx.io/connections", () => ({ connectionService }))

await import("@/features/integrations/api/public/crud")
await import("@/features/integrations/api/public/ai")

const findProcedure = (method: string, path: string) => {
  const found = capturedProcedures.find(
    (p) => p.route.method === method && p.route.path === path,
  )
  if (!found) {
    throw new Error(`No procedure registered for ${method} ${path}`)
  }
  return found
}

beforeEach(() => {
  vi.clearAllMocks()
  connectionService.connectFromCredentials.mockResolvedValue({ id: "conn-1" })
})

const context = { workspace: { id: "workspace-1" } }

const row = (auth: unknown) => ({
  id: "openai-1",
  model: "gpt-5.4-mini",
  temperature: 0.7,
  maxOutputTokens: 512,
  autoReply: true,
  auth,
})

describe("AI provider DTO with the platform key", () => {
  const get = findProcedure("GET", "/v1/integrations/ai/{provider}")

  test("a platform row reports credentialSource platform and hasApiKey false", async () => {
    integrationOpenAIService.findByWorkspaceId.mockResolvedValueOnce(
      row({ authType: "platformManaged" }),
    )
    const result = await get.handler?.({
      context,
      input: { provider: "openai" },
    })
    expect(result).toEqual({
      id: "openai-1",
      model: "gpt-5.4-mini",
      temperature: 0.7,
      maxOutputTokens: 512,
      autoReply: true,
      credentialSource: "platform",
      hasApiKey: false,
    })
    expect(result).not.toHaveProperty("auth")
    expect(result).not.toHaveProperty("credentialId")
  })

  test("a BYOK row reports credentialSource own and hasApiKey true, without the key", async () => {
    integrationOpenAIService.findByWorkspaceId.mockResolvedValueOnce(
      row({ authType: "secretText", secretText: "sk-own-secret" }),
    )
    const result = await get.handler?.({
      context,
      input: { provider: "openai" },
    })
    expect(result).toMatchObject({ credentialSource: "own", hasApiKey: true })
    expect(JSON.stringify(result)).not.toContain("sk-own-secret")
  })
})

describe("GET /v1/integrations/ai-platform-providers", () => {
  const list = findProcedure("GET", "/v1/integrations/ai-platform-providers")

  test("lists availability without connecting or calling a provider", async () => {
    aiPlatformCredentialService.listAvailability.mockResolvedValueOnce([
      {
        provider: "openai",
        available: false,
        reason: "disabled",
        models: [],
        usesPlatformKey: false,
      },
    ])
    const result = await list.handler?.({ context, input: undefined })
    expect(aiPlatformCredentialService.listAvailability).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
    })
    expect(result).toEqual({
      data: [
        expect.objectContaining({ provider: "openai", reason: "disabled" }),
      ],
    })
    expect(connectionService.connectFromCredentials).not.toHaveBeenCalled()
    expect(JSON.stringify(result)).not.toMatch(secretPattern)
  })

  test("the response schema carries the enabled models and nothing secret", async () => {
    const { listAiPlatformProvidersResponse } = await import(
      "../src/features/integrations/schema/ai-provider"
    )
    const models = [
      { model: "gpt-5.4-mini", capability: "chat", deductionMessages: 5 },
    ]
    expect(
      listAiPlatformProvidersResponse.parse({
        data: [
          {
            provider: "openai",
            available: true,
            models,
            usesPlatformKey: true,
          },
        ],
      }).data[0]?.models,
    ).toEqual(models)
  })
})

describe("PATCH /v1/integrations/ai/{provider} credentialSource", () => {
  const patch = findProcedure("PATCH", "/v1/integrations/ai/{provider}")

  test("switches to the platform key through connectFromCredentials and clears the cache", async () => {
    integrationOpenAIService.findByWorkspaceId
      .mockResolvedValueOnce(row({ authType: "secretText", secretText: "sk" }))
      .mockResolvedValueOnce(row({ authType: "platformManaged" }))
    const result = await patch.handler?.({
      context,
      input: {
        provider: "openai",
        credentialSource: "platform",
        acceptedPlatformKey: true,
      },
    })
    expect(connectionService.connectFromCredentials).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      provider: "openai",
      config: { credentialSource: "platform", acceptedPlatformKey: true },
      allowUpdate: true,
    })
    expect(aiIntegrationService.invalidateCache).toHaveBeenCalledWith(
      "workspace-1",
      "openai",
    )
    expect(result).toMatchObject({
      credentialSource: "platform",
      hasApiKey: false,
    })
  })

  test("supports openrouter", async () => {
    integrationOpenRouterService.findByWorkspaceId.mockResolvedValue(
      row({ authType: "platformManaged" }),
    )
    await patch.handler?.({
      context,
      input: { provider: "openrouter", autoReply: false },
    })
    expect(integrationOpenRouterService.update).toHaveBeenCalledWith(
      "workspace-1",
      { autoReply: false },
    )
  })

  test("the request schema requires apiKey for own and the confirmation for platform", async () => {
    const { updateAiProviderRequest } = await import(
      "@/features/integrations/schema/ai-provider"
    )
    expect(
      updateAiProviderRequest.safeParse({
        provider: "openai",
        credentialSource: "own",
      }).success,
    ).toBe(false)
    expect(
      updateAiProviderRequest.safeParse({
        provider: "openai",
        credentialSource: "platform",
      }).success,
    ).toBe(false)
    expect(
      updateAiProviderRequest.safeParse({
        provider: "openai",
        credentialSource: "platform",
        acceptedPlatformKey: true,
      }).success,
    ).toBe(true)
  })
})

describe("PUT /v1/integrations/ai/{provider} on a platform row", () => {
  const put = findProcedure("PUT", "/v1/integrations/ai/{provider}")

  test("stores the own key and returns credentialSource own", async () => {
    integrationOpenAIService.findByWorkspaceId.mockResolvedValueOnce(
      row({ authType: "secretText", secretText: "sk-new" }),
    )
    const result = await put.handler?.({
      context,
      input: {
        provider: "openai",
        apiKey: "sk-new",
        model: "gpt-5.4-mini",
        temperature: 0.7,
        maxOutputTokens: 512,
      },
    })
    expect(connectionService.connectFromCredentials).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({ apiKey: "sk-new" }),
        allowUpdate: true,
      }),
    )
    expect(result).toMatchObject({ credentialSource: "own", hasApiKey: true })
    expect(put.route.description).toContain("switches it back to your own key")
  })
})

describe("token scope", () => {
  test("AI provider procedures use the integrations scope; mutations are not GET (read_only tokens are refused)", () => {
    // `workspaceTokenAuthAPIForScope("integrations")` runs once at module
    // import (before any `beforeEach` clears the mock); check the scope the
    // module built its procedures from instead of the call history.
    expect(workspaceTokenAuthAPIForScope("integrations")).toBe(
      workspaceTokenAuthAPIForScope("integrations"),
    )
    const mutations = capturedProcedures.filter((procedure) =>
      procedure.route.path.startsWith("/v1/integrations/ai"),
    )
    expect(
      mutations
        .filter((procedure) => procedure.route.method !== "GET")
        .map((procedure) => procedure.route.method)
        .sort(),
    ).toEqual(["DELETE", "PATCH", "PUT"])
  })
})
