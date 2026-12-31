import { beforeEach, describe, expect, test, vi } from "vitest"
import { ChatbotXException } from "../src/errors"

const mocks = vi.hoisted(() => ({
  assertPublicUrl: vi.fn(),
  createId: vi.fn(() => "api-1"),
  dispatchAuditRecord: vi.fn(),
  dispatchStagedInstalls: vi.fn(),
  findByInboxId: vi.fn(),
  findWorkspaceIntegration: vi.fn(),
  generateApiChannelToken: vi.fn(),
  generateSigningSecret: vi.fn(),
  inboxCreate: vi.fn(),
  rotateToken: vi.fn(),
  transaction: vi.fn(),
  upsertConnectionRow: vi.fn(),
  withQuotaCompensation: vi.fn(
    async (_input: unknown, operation: () => Promise<unknown>) =>
      await operation(),
  ),
}))

vi.mock("../src/template/installation-dispatch", () => ({
  dispatchStagedInstalls: mocks.dispatchStagedInstalls,
}))
vi.mock("../src/audit/dispatcher", () => ({
  dispatchAuditRecord: mocks.dispatchAuditRecord,
}))

vi.mock("../src/inbox/service", () => ({
  inboxService: { create: mocks.inboxCreate, disconnect: vi.fn() },
}))

vi.mock("../src/connection", () => ({
  CONNECTION_STORE_BINDINGS: { api: { duplicateConstraint: undefined } },
  upsertConnectionRow: mocks.upsertConnectionRow,
  withQuotaCompensation: mocks.withQuotaCompensation,
}))

vi.mock("../src/connection/state-service", () => ({
  connectionStateService: { disconnectInbox: vi.fn() },
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: mocks.transaction },
}))

vi.mock("@chatbotx.io/database/partials", () => ({
  integrationTypes: { enum: { api: "api" } },
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  integrationApiRepository: {
    findByInboxId: mocks.findByInboxId,
    findWorkspaceIntegration: mocks.findWorkspaceIntegration,
    rotateToken: mocks.rotateToken,
  },
}))

vi.mock("@chatbotx.io/utils", () => ({
  createId: mocks.createId,
}))

vi.mock("../src/net/ssrf-guard", () => ({
  assertPublicUrl: mocks.assertPublicUrl,
}))

vi.mock("../src/workspace-api-token/credentials", () => ({
  generateApiChannelToken: mocks.generateApiChannelToken,
  generateSigningSecret: mocks.generateSigningSecret,
}))

const { integrationApiService } = await import("../src/integration-api/service")

describe("integrationApiService.connect", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.createId.mockReturnValue("api-1")
    mocks.withQuotaCompensation.mockImplementation(
      async (_input: unknown, operation: () => Promise<unknown>) =>
        await operation(),
    )
    mocks.inboxCreate.mockResolvedValue({
      inbox: { id: "api-1" },
      wasCreated: true,
    })
    mocks.upsertConnectionRow.mockResolvedValue({ id: "conn-1" })
    mocks.findByInboxId.mockResolvedValue({ id: "api-1" })
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn({ tx: true }),
    )
    mocks.generateApiChannelToken.mockResolvedValue({
      token: "cbx_api_token",
      tokenHash: "hash",
      tokenPrefix: "prefix",
    })
    mocks.generateSigningSecret.mockReturnValue("signing-secret")
  })

  test("uses actorUserId, not ownerId, for API channel audit records", async () => {
    await integrationApiService.connect({
      ownerId: "owner-1",
      actorUserId: "admin-1",
      workspaceId: "workspace-1",
      name: "Support API",
      auth: { authType: "custom", signingSecret: "secret" },
      tokenHash: "hash",
      tokenPrefix: "prefix",
      callbackUrl: null,
    })

    expect(mocks.upsertConnectionRow).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        provider: "api",
        ownerId: "owner-1",
        actorUserId: "admin-1",
        inboxId: "api-1",
      }),
    )
    expect(mocks.dispatchAuditRecord).toHaveBeenCalledTimes(1)
    expect(mocks.dispatchAuditRecord).toHaveBeenCalledWith({
      userId: "admin-1",
      workspaceId: "workspace-1",
      action: "create",
      detail: "created a new API key (#api-1)",
    })
  })

  test("defers API channel audit attribution to workspace-token context", async () => {
    await integrationApiService.connect({
      ownerId: "owner-1",
      workspaceId: "workspace-1",
      name: "Support API",
      auth: { authType: "custom", signingSecret: "secret" },
      tokenHash: "hash",
      tokenPrefix: "prefix",
      callbackUrl: null,
    })

    expect(mocks.dispatchAuditRecord).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      action: "create",
      detail: "created a new API key (#api-1)",
    })
  })

  test("uses actorUserId for both workspace and API key audit rows", async () => {
    await integrationApiService.connect({
      ownerId: "owner-1",
      actorUserId: "owner-1",
      name: "New Workspace API",
      auth: { authType: "custom", signingSecret: "secret" },
      tokenHash: "hash",
      tokenPrefix: "prefix",
      callbackUrl: "https://example.com/callback",
      createWorkspace: async () => "workspace-2",
    })

    expect(mocks.dispatchAuditRecord).toHaveBeenCalledTimes(2)
    expect(mocks.dispatchAuditRecord).toHaveBeenNthCalledWith(1, {
      userId: "owner-1",
      workspaceId: "workspace-2",
      action: "create",
      detail: "created the workspace (#workspace-2)",
    })
    expect(mocks.dispatchAuditRecord).toHaveBeenNthCalledWith(2, {
      userId: "owner-1",
      workspaceId: "workspace-2",
      action: "create",
      detail: "created a new API key (#api-1)",
    })
  })

  test("dispatches the staged installs once after a connect that created the workspace", async () => {
    const order: string[] = []
    mocks.transaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) => {
        const result = await fn({ tx: true })
        order.push("commit")
        return result
      },
    )
    mocks.dispatchStagedInstalls.mockImplementation(() => {
      order.push("dispatch")
      return Promise.resolve(undefined)
    })

    await integrationApiService.connect({
      ownerId: "owner-1",
      actorUserId: "owner-1",
      name: "New Workspace API",
      auth: { authType: "custom", signingSecret: "secret" },
      tokenHash: "hash",
      tokenPrefix: "prefix",
      callbackUrl: null,
      createWorkspace: async () => "workspace-2",
    })

    expect(order).toEqual(["commit", "dispatch"])
    expect(mocks.dispatchStagedInstalls).toHaveBeenCalledTimes(1)
    expect(mocks.dispatchStagedInstalls).toHaveBeenCalledWith("workspace-2")
  })

  test("does not dispatch for an existing workspace", async () => {
    await integrationApiService.connect({
      ownerId: "owner-1",
      workspaceId: "workspace-1",
      name: "Support API",
      auth: { authType: "custom", signingSecret: "secret" },
      tokenHash: "hash",
      tokenPrefix: "prefix",
      callbackUrl: null,
    })

    expect(mocks.dispatchStagedInstalls).not.toHaveBeenCalled()
  })

  test("does not dispatch when the transaction rolls back", async () => {
    mocks.upsertConnectionRow.mockRejectedValueOnce(new Error("insert failed"))

    await expect(
      integrationApiService.connect({
        ownerId: "owner-1",
        name: "New Workspace API",
        auth: { authType: "custom", signingSecret: "secret" },
        tokenHash: "hash",
        tokenPrefix: "prefix",
        callbackUrl: null,
        createWorkspace: async () => "workspace-2",
      }),
    ).rejects.toThrow("insert failed")

    expect(mocks.dispatchStagedInstalls).not.toHaveBeenCalled()
  })

  test("returns invalidRequestData when the callback URL is rejected", async () => {
    mocks.assertPublicUrl.mockRejectedValueOnce(new Error("private address"))

    const result = integrationApiService.createWithToken({
      ownerId: "owner-1",
      workspaceId: "workspace-1",
      name: "Support API",
      callbackUrl: "http://10.0.0.1/hook",
    })

    await expect(result).rejects.toBeInstanceOf(ChatbotXException)
    await expect(result).rejects.toMatchObject({
      code: "invalidRequestData",
      httpStatusCode: 422,
      message: "private address",
    })
    expect(mocks.generateApiChannelToken).not.toHaveBeenCalled()
    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(mocks.upsertConnectionRow).not.toHaveBeenCalled()
  })

  test("skips the SSRF check when no callback URL is given", async () => {
    await integrationApiService.createWithToken({
      ownerId: "owner-1",
      workspaceId: "workspace-1",
      name: "Support API",
      callbackUrl: null,
    })

    expect(mocks.assertPublicUrl).not.toHaveBeenCalled()
    expect(mocks.upsertConnectionRow).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: expect.objectContaining({ callbackUrl: null }),
      }),
    )
  })

  test("mints a token, validates the callback URL, and returns the upserted connection", async () => {
    const connection = { id: "conn-1" }
    mocks.upsertConnectionRow.mockResolvedValue(connection)

    const result = await integrationApiService.createWithToken({
      ownerId: "owner-1",
      actorUserId: "admin-1",
      workspaceId: "workspace-1",
      name: "Support API",
      callbackUrl: "https://example.com/callback",
    })

    expect(mocks.assertPublicUrl).toHaveBeenCalledWith(
      "https://example.com/callback",
      "API channel callback URL",
    )
    expect(result).toEqual({
      workspaceId: "workspace-1",
      inboxId: "api-1",
      token: "cbx_api_token",
      connection,
    })
    expect(mocks.upsertConnectionRow).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: {
          authType: "custom",
          callbackUrl: "https://example.com/callback",
          signingSecret: "signing-secret",
        },
        extraConfig: {
          callbackUrl: "https://example.com/callback",
          tokenHash: "hash",
          tokenPrefix: "prefix",
        },
      }),
    )
  })
})

describe("integrationApiService.rotateToken", () => {
  const ref = { id: "1", workspaceId: "10" }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findWorkspaceIntegration.mockResolvedValue({
      ...ref,
      inbox: { status: "connected" },
    })
    mocks.generateApiChannelToken.mockResolvedValue({
      token: "new-token",
      tokenHash: "hash",
      tokenPrefix: "prefix",
    })
    mocks.rotateToken.mockResolvedValue(ref)
  })

  test("rotates the token of a connected channel and records it", async () => {
    await expect(integrationApiService.rotateToken(ref)).resolves.toEqual({
      token: "new-token",
    })

    expect(mocks.findWorkspaceIntegration).toHaveBeenCalledWith(ref)
    expect(mocks.rotateToken).toHaveBeenCalledWith({
      ...ref,
      tokenHash: "hash",
      tokenPrefix: "prefix",
    })
    expect(mocks.dispatchAuditRecord).toHaveBeenCalledExactlyOnceWith({
      action: "update",
      detail: "rotated the API key (#1)",
    })
  })

  test("refuses a disconnected channel without generating a token", async () => {
    mocks.findWorkspaceIntegration.mockResolvedValue({
      ...ref,
      inbox: { status: "disconnected" },
    })

    const refusal = integrationApiService.rotateToken(ref)
    await expect(refusal).rejects.toBeInstanceOf(ChatbotXException)
    await expect(refusal).rejects.toMatchObject({
      code: "inboxDisconnected",
      httpStatusCode: 400,
    })
    expect(mocks.generateApiChannelToken).not.toHaveBeenCalled()
    expect(mocks.rotateToken).not.toHaveBeenCalled()
    expect(mocks.dispatchAuditRecord).not.toHaveBeenCalled()
  })

  test("hands out no token when the channel disconnects before the write", async () => {
    mocks.rotateToken.mockResolvedValue(null)

    const refusal = integrationApiService.rotateToken(ref)
    await expect(refusal).rejects.toBeInstanceOf(ChatbotXException)
    await expect(refusal).rejects.toMatchObject({
      code: "inboxDisconnected",
      httpStatusCode: 400,
    })
    expect(mocks.dispatchAuditRecord).not.toHaveBeenCalled()
  })

  test("reports a channel missing from the workspace as not found", async () => {
    mocks.findWorkspaceIntegration.mockResolvedValue(null)

    await expect(integrationApiService.rotateToken(ref)).rejects.toMatchObject({
      message: "Integration API not found",
      httpStatusCode: 404,
    })
    expect(mocks.rotateToken).not.toHaveBeenCalled()
  })
})
