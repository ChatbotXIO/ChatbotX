// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findByTokenHash: vi.fn(),
  findWorkspace: vi.fn(),
  isScheduledForDeletion: vi.fn(),
  findInbox: vi.fn(),
  resolveFreezeReason: vi.fn(),
}))

vi.mock("server-only", () => ({}))
vi.mock("@chatbotx.io/business", () => ({
  inboxService: { find: mocks.findInbox },
  isWorkspaceScheduledForDeletion: mocks.isScheduledForDeletion,
  resolveWorkspaceFreezeReasonById: mocks.resolveFreezeReason,
  workspaceService: { findById: mocks.findWorkspace },
}))
vi.mock("@chatbotx.io/business/workspace-api-token/credentials", () => ({
  hashToken: async (token: string) => `hash:${token}`,
}))
vi.mock("@/features/integration-api/queries/find-by-token-hash", () => ({
  findIntegrationApiByTokenHash: mocks.findByTokenHash,
}))

const { channelApiTokenAuthMidddleware } = await import(
  "@/middlewares/channel-api-token-auth"
)

const next = vi.fn(async (opts?: { context: Record<string, unknown> }) => ({
  output: "ok",
  context: opts?.context,
}))

const call = (
  authorization: string | null = "Bearer good",
  method: "GET" | "POST" = "POST",
) =>
  (
    channelApiTokenAuthMidddleware as unknown as (opts: {
      context: { headers: Headers }
      next: typeof next
      procedure: { "~orpc": { route: { method: string } } }
    }) => Promise<unknown>
  )({
    context: {
      headers: new Headers(
        authorization ? { Authorization: authorization } : {},
      ),
    },
    next,
    procedure: { "~orpc": { route: { method } } },
  })

const integrationApi = {
  id: "integration-1",
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  enabled: true,
}
const workspace = { id: "ws-1" }
const inbox = (status: "connected" | "disconnected") => ({
  id: "inbox-1",
  workspaceId: "ws-1",
  channel: "api",
  status,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findByTokenHash.mockResolvedValue(integrationApi)
  mocks.findWorkspace.mockResolvedValue(workspace)
  mocks.isScheduledForDeletion.mockReturnValue(false)
  mocks.findInbox.mockResolvedValue(inbox("connected"))
  mocks.resolveFreezeReason.mockResolvedValue({ freezeReason: null })
})

describe("channelApiTokenAuthMidddleware", () => {
  test("accepts an enabled token whose inbox is connected", async () => {
    await call()

    expect(mocks.findByTokenHash).toHaveBeenCalledWith({
      tokenHash: "hash:good",
    })
    expect(mocks.findInbox).toHaveBeenCalledWith({ where: { id: "inbox-1" } })
    expect(next).toHaveBeenCalledExactlyOnceWith({
      context: {
        integrationApi,
        inbox: inbox("connected"),
        workspace,
        apiCredentialId: "channel-api:integration-1",
      },
    })
  })

  test("refuses a request without a bearer token", async () => {
    await expect(call(null)).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    expect(next).not.toHaveBeenCalled()
  })

  test("refuses a token that has no integration row", async () => {
    mocks.findByTokenHash.mockResolvedValue(null)

    await expect(call()).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    expect(next).not.toHaveBeenCalled()
  })

  test("refuses a token that is not enabled", async () => {
    mocks.findByTokenHash.mockResolvedValue({
      ...integrationApi,
      enabled: false,
    })

    await expect(call()).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    expect(next).not.toHaveBeenCalled()
  })

  test("refuses a token whose inbox no longer exists", async () => {
    mocks.findInbox.mockResolvedValue(undefined)

    await expect(call()).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    expect(next).not.toHaveBeenCalled()
  })

  test("refuses an enabled token whose inbox is disconnected", async () => {
    mocks.findInbox.mockResolvedValue(inbox("disconnected"))

    await expect(call()).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    expect(next).not.toHaveBeenCalled()
  })

  test("accepts the same token once its inbox is connected again", async () => {
    mocks.findInbox.mockResolvedValueOnce(inbox("disconnected"))
    await expect(call()).rejects.toMatchObject({ code: "UNAUTHORIZED" })

    await call()

    expect(next).toHaveBeenCalledOnce()
  })

  test("reports a scheduled workspace deletion before the inbox status", async () => {
    mocks.isScheduledForDeletion.mockReturnValue(true)
    mocks.findInbox.mockResolvedValue(inbox("disconnected"))

    await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(next).not.toHaveBeenCalled()
  })

  test("refuses a write with 402 while the workspace is frozen", async () => {
    mocks.resolveFreezeReason.mockResolvedValue({
      freezeReason: "ownerBlocked",
    })

    await expect(call("Bearer good", "POST")).rejects.toMatchObject({
      code: "workspaceBlocked",
      status: 402,
    })
    expect(mocks.resolveFreezeReason).toHaveBeenCalledExactlyOnceWith("ws-1")
    expect(next).not.toHaveBeenCalled()
  })

  test("still serves a read while the workspace is frozen", async () => {
    mocks.resolveFreezeReason.mockResolvedValue({
      freezeReason: "ownerBlocked",
    })

    await call("Bearer good", "GET")

    expect(next).toHaveBeenCalledOnce()
  })

  test("reports a disconnected inbox before the frozen workspace", async () => {
    mocks.findInbox.mockResolvedValue(inbox("disconnected"))
    mocks.resolveFreezeReason.mockResolvedValue({
      freezeReason: "ownerBlocked",
    })

    await expect(call()).rejects.toMatchObject({ code: "UNAUTHORIZED" })
  })
})
