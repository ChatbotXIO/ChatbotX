import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  deleteWhere: vi.fn(),
  findQuota: vi.fn(),
  findWorkspace: vi.fn(),
  findFirst: vi.fn(),
  findMany: vi.fn(async () => []),
  insertReturning: vi.fn(),
  insertValues: vi.fn(),
  transaction: vi.fn(),
  updateSet: vi.fn(),
  updateWhere: vi.fn(),
  validateBaseUrl: vi.fn(async (baseURL: string) => baseURL.trim()),
}))

vi.mock("../src/integration-openai-compatible/validate-base-url", () => ({
  normalizeOpenaiCompatibleBaseUrl: (baseURL: string) => baseURL.trim(),
  validateOpenaiCompatibleBaseUrlForEnvironment: mocks.validateBaseUrl,
}))

vi.mock("../src/user/entitlements", () => ({
  isBillingEnabled: vi.fn(async () => true),
}))
vi.mock("../src/audit/dispatcher", () => ({ dispatchAuditRecord: vi.fn() }))

vi.mock("@chatbotx.io/database/client", () => ({
  and: vi.fn(),
  db: {
    delete: vi.fn(() => ({ where: mocks.deleteWhere })),
    query: {
      userQuotaModel: { findFirst: mocks.findQuota },
      workspaceModel: { findFirst: mocks.findWorkspace },
      integrationOpenaiCompatibleModel: {
        findFirst: mocks.findFirst,
        findMany: mocks.findMany,
      },
    },
    transaction: mocks.transaction,
    update: vi.fn(() => ({
      set: mocks.updateSet,
    })),
  },
  eq: vi.fn(),
  isDatabaseError: vi.fn(() => false),
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  integrationModel: { id: "id" },
  integrationOpenaiCompatibleModel: { id: "id", workspaceId: "workspaceId" },
  userQuotaModel: {},
}))

vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: vi.fn(),
}))

vi.mock("@chatbotx.io/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/utils")>()),
  createId: vi.fn(() => "generated-id"),
}))

const { integrationOpenaiCompatibleService } = await import(
  "../src/integration-openai-compatible/service"
)

describe("IntegrationOpenaiCompatibleService", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findMany.mockResolvedValue([])
    mocks.findWorkspace.mockResolvedValue({ ownerId: "owner-1" })
    mocks.findQuota.mockResolvedValue(undefined)
    mocks.validateBaseUrl.mockImplementation(async (baseURL: string) =>
      baseURL.trim(),
    )
    mocks.insertReturning.mockResolvedValue([{ id: "integration-1" }])
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn({
        insert: vi.fn(() => ({
          values: (data: unknown) => {
            mocks.insertValues(data)
            return { returning: mocks.insertReturning }
          },
        })),
      }),
    )
    mocks.updateSet.mockReturnValue({ where: mocks.updateWhere })
  })

  test("validates and persists normalized base URL on connect", async () => {
    mocks.validateBaseUrl.mockResolvedValue("https://example.com/v1")

    await integrationOpenaiCompatibleService.connect({
      workspaceId: "workspace-1",
      name: "NIM",
      preset: "nim",
      baseURL: " https://example.com/v1 ",
      defaultModel: "model-1",
      apiKey: "secret",
    })

    expect(mocks.validateBaseUrl).toHaveBeenCalledWith(
      " https://example.com/v1 ",
    )
    expect(mocks.insertValues).toHaveBeenLastCalledWith(
      expect.objectContaining({
        baseURL: "https://example.com/v1",
      }),
    )
  })

  test("validates changed base URL on update and persists normalized value", async () => {
    mocks.findFirst.mockResolvedValue({
      id: "openai-compatible-1",
      baseURL: "https://old.example.com/v1",
    })
    mocks.validateBaseUrl.mockResolvedValue("https://new.example.com/v1")

    await integrationOpenaiCompatibleService.update(
      "workspace-1",
      "openai-compatible-1",
      { baseURL: " https://new.example.com/v1 " },
    )

    expect(mocks.validateBaseUrl).toHaveBeenCalledWith(
      "https://new.example.com/v1",
    )
    expect(mocks.updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        baseURL: "https://new.example.com/v1",
      }),
    )
  })

  test("does not run environment validation when normalized base URL is unchanged", async () => {
    mocks.findFirst.mockResolvedValue({
      id: "openai-compatible-1",
      baseURL: "https://example.com/v1",
    })

    await integrationOpenaiCompatibleService.update(
      "workspace-1",
      "openai-compatible-1",
      { baseURL: " https://example.com/v1 " },
    )

    expect(mocks.validateBaseUrl).not.toHaveBeenCalled()
    expect(mocks.updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        baseURL: "https://example.com/v1",
      }),
    )
  })

  test("does not keep a stored API key across an origin change", async () => {
    mocks.findFirst.mockResolvedValue({
      id: "openai-compatible-1",
      auth: { authType: "secretText", secretText: "stored-key" },
      baseURL: "https://old.example.com/v1",
    })

    await expect(
      integrationOpenaiCompatibleService.update(
        "workspace-1",
        "openai-compatible-1",
        { baseURL: "https://new.example.com/v1" },
      ),
    ).rejects.toMatchObject({ field: "apiKey" })
    expect(mocks.updateSet).not.toHaveBeenCalled()

    await integrationOpenaiCompatibleService.update(
      "workspace-1",
      "openai-compatible-1",
      { apiKey: "new-key", baseURL: "https://new.example.com/v1" },
    )
    expect(mocks.updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: expect.objectContaining({ secretText: "new-key" }),
      }),
    )
  })

  test.each([
    "http://example.com/v1",
    "https://example.com:8443/v1",
  ])("does not keep a stored API key for %s", async (baseURL) => {
    mocks.findFirst.mockResolvedValue({
      id: "openai-compatible-1",
      auth: { authType: "secretText", secretText: "stored-key" },
      baseURL: "https://example.com/v1",
    })

    await expect(
      integrationOpenaiCompatibleService.update(
        "workspace-1",
        "openai-compatible-1",
        { baseURL },
      ),
    ).rejects.toMatchObject({ field: "apiKey" })
    expect(mocks.updateSet).not.toHaveBeenCalled()
  })

  test("keeps a stored API key for a new path on the same origin", async () => {
    mocks.findFirst.mockResolvedValue({
      id: "openai-compatible-1",
      auth: { authType: "secretText", secretText: "stored-key" },
      baseURL: "https://example.com/v1",
    })

    await integrationOpenaiCompatibleService.update(
      "workspace-1",
      "openai-compatible-1",
      { baseURL: "https://example.com/v2" },
    )

    expect(mocks.updateSet).toHaveBeenCalledWith({
      baseURL: "https://example.com/v2",
    })
  })

  describe("when the owner's plan blocks own AI keys", () => {
    beforeEach(() => {
      mocks.findQuota.mockImplementation(async ({ where }) =>
        where.userId === "owner-1" ? { ownAiKeysBlocked: true } : undefined,
      )
      mocks.findFirst.mockResolvedValue({
        id: "openai-compatible-1",
        integrationId: "integration-1",
        auth: { authType: "secretText", secretText: "stored-key" },
        baseURL: "https://example.com/v1",
      })
    })

    test.each([
      ["the key", { apiKey: "new-key" }],
      ["the base address", { baseURL: "https://example.com/v2" }],
      ["both", { apiKey: "new-key", baseURL: "https://new.example.com/v1" }],
    ])("refuses replacing %s", async (_label, data) => {
      await expect(
        integrationOpenaiCompatibleService.update(
          "workspace-1",
          "openai-compatible-1",
          data,
        ),
      ).rejects.toMatchObject({ code: "ownAiKeyBlocked", httpStatusCode: 403 })
      expect(mocks.findWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "workspace-1" } }),
      )
      expect(mocks.validateBaseUrl).not.toHaveBeenCalled()
      expect(mocks.updateSet).not.toHaveBeenCalled()
    })

    test.each([
      ["switching off", { enabled: false }],
      ["switching on", { enabled: true }],
      [
        "changing the model with the same base address",
        { defaultModel: "model-2", baseURL: "https://example.com/v1" },
      ],
    ])("still allows %s", async (_label, data) => {
      await integrationOpenaiCompatibleService.update(
        "workspace-1",
        "openai-compatible-1",
        data,
      )
      expect(mocks.updateSet).toHaveBeenCalledWith(data)
    })

    test("still allows clearing the key", async () => {
      await integrationOpenaiCompatibleService.update(
        "workspace-1",
        "openai-compatible-1",
        { apiKey: "" },
      )
      expect(mocks.updateSet).toHaveBeenCalledWith({ auth: null })
    })

    test("still allows disconnecting", async () => {
      await integrationOpenaiCompatibleService.disconnect(
        "workspace-1",
        "openai-compatible-1",
      )
      expect(mocks.deleteWhere).toHaveBeenCalledOnce()
    })

    test("refuses a new connection", async () => {
      await expect(
        integrationOpenaiCompatibleService.connect({
          workspaceId: "workspace-1",
          name: "NIM",
          preset: "nim",
          baseURL: "https://example.com/v1",
          defaultModel: "model-1",
          apiKey: "secret",
        }),
      ).rejects.toMatchObject({ code: "ownAiKeyBlocked" })
      expect(mocks.transaction).not.toHaveBeenCalled()
    })
  })
})
