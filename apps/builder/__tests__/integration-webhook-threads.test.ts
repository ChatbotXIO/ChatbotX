// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const threadsFindDecryptedByClientId = vi.fn()
const threadsHandleRequest = vi.fn()
const findOwnerUserIdByWorkspaceId = vi.fn()
const identifyInboxAndIntegrationAuthFromIdentifier = vi.fn()
const integrationQueueAdd = vi.fn()
const resolveBinding = vi.fn()
const loggerInfo = vi.fn()
const loggerDebug = vi.fn()
const loggerError = vi.fn()
const loggerWarn = vi.fn()
vi.mock("@chatbotx.io/business", () => ({
  customDomainService: { findActiveByDomain: vi.fn() },
  platformCredentialService: {
    findDecryptedThreadsByClientId: threadsFindDecryptedByClientId,
    findDecryptedPlatform: vi.fn(),
    findDecryptedForUser: vi.fn(),
  },
  tenantService: { findById: vi.fn() },
  webhookRouteService: { resolveBinding },
  workspaceMemberService: { findOwnerUserIdByWorkspaceId },
}))

vi.mock("@chatbotx.io/channel-registry/registry", () => ({
  integrationService: { identifyInboxAndIntegrationAuthFromIdentifier },
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { update: vi.fn() },
  eq: vi.fn(),
}))

vi.mock("@chatbotx.io/database/partials", () => ({
  inboxStatuses: { enum: { disconnected: "disconnected" } },
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  inboxModel: {},
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: {
    providerAccountEvent: "providerAccountEvent",
    messageStatus: "messageStatus",
  },
  enqueueIntegrationJob: (job: { type: string }, options: unknown) =>
    integrationQueueAdd(job.type, job, options),
  integrationQueue: { add: integrationQueueAdd },
}))

vi.mock("@/env", () => ({
  isCloud: vi.fn(() => false),
}))

vi.mock("@/features/integration-telegram/queries", () => ({
  findIntegrationTelegramByBotId: vi.fn(),
}))

vi.mock("@/features/integration-tiktok/queries", () => ({
  findIntegrationTiktokByOpenId: vi.fn(),
}))

vi.mock("@/integration", () => ({
  integrations: {
    threads: { name: "threads", handleRequest: threadsHandleRequest },
  },
}))

vi.mock("@/lib/log", () => ({
  logger: {
    debug: loggerDebug,
    error: loggerError,
    info: loggerInfo,
    warn: loggerWarn,
  },
}))

vi.mock("@/lib/oauth-broker", () => ({
  isBrokerHost: () => false,
}))

const { handleWebhook } = await import(
  "../src/app/integrations/[...integration]/webhook"
)

const asNextRequest = (url: string, body?: string) => {
  const request = new Request(url, body ? { method: "POST", body } : undefined)
  return Object.assign(request, { nextUrl: new URL(url) }) as never
}

beforeEach(() => {
  vi.clearAllMocks()
  findOwnerUserIdByWorkspaceId.mockResolvedValue("owner-1")
  threadsFindDecryptedByClientId.mockResolvedValue({
    config: {
      clientId: "app-1",
      clientSecret: "secret-1",
      verifyToken: "verify-1",
      version: "v1.0",
    },
  })
  threadsHandleRequest.mockResolvedValue("ok")
})

describe("threads webhook routing", () => {
  const request = () =>
    asNextRequest(
      "http://localhost/integrations/threads/webhook?appId=app-1&workspaceId=ws-1",
      JSON.stringify({ app_id: "app-1", topic: "moderate" }),
    )

  test("selects the app-specific credential instead of the platform-global default", async () => {
    await handleWebhook("threads", request())

    expect(threadsFindDecryptedByClientId).toHaveBeenCalledWith({
      clientId: "app-1",
    })
    expect(threadsHandleRequest).toHaveBeenCalledOnce()
    expect(loggerInfo).not.toHaveBeenCalledWith(
      expect.anything(),
      "Webhook request body",
    )
  })

  test("returns 404 when appId is missing", async () => {
    const response = await handleWebhook(
      "threads",
      asNextRequest("http://localhost/integrations/threads/webhook"),
    )

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toEqual({
      message: "Integration is not configured",
    })
    expect(threadsFindDecryptedByClientId).not.toHaveBeenCalled()
  })

  test("returns 404 when the credential has no app id to scope the route", async () => {
    threadsFindDecryptedByClientId.mockResolvedValueOnce({
      config: { clientSecret: "secret-1" },
      userId: "reseller-1",
    })

    const response = await handleWebhook("threads", request())

    expect(response.status).toBe(404)
    expect(threadsHandleRequest).not.toHaveBeenCalled()
  })

  test("returns 404 when the appId does not resolve to a configured credential", async () => {
    threadsFindDecryptedByClientId.mockResolvedValueOnce(undefined)

    const response = await handleWebhook("threads", request())

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toEqual({
      message: "Integration is not configured",
    })
    expect(loggerDebug).toHaveBeenCalledWith(
      expect.objectContaining({
        appId: "app-1",
        integrationType: "threads",
      }),
      "No configured Threads credential for webhook appId",
    )
  })

  describe("an event of a Threads account", () => {
    const commentEvent = {
      type: "incomingComment",
      data: {
        integrationIdentifier: "threads-account-1",
        integrationType: "threads",
        payload: {},
      },
    }
    const deliverComment = async () => {
      threadsFindDecryptedByClientId.mockResolvedValueOnce({
        config: {
          clientId: "app-1",
          clientSecret: "secret-1",
          verifyToken: "verify-1",
          version: "v1.0",
        },
        userId: "reseller-1",
      })
      threadsHandleRequest.mockImplementationOnce(async ({ queue }) => {
        await queue.add("incomingComment", commentEvent)
        return "ok"
      })
      await expect(handleWebhook("threads", request())).resolves.toMatchObject({
        status: 200,
      })
    }

    beforeEach(() => {
      identifyInboxAndIntegrationAuthFromIdentifier.mockResolvedValue({
        inbox: { workspaceId: "ws-1" },
        integrationRow: { id: "int-1", auth: { clientId: "app-1" } },
      })
      resolveBinding.mockResolvedValue({
        workspaceId: "ws-1",
        integrationId: "int-1",
        pageAppId: "app-1",
        workspaceOwnerId: "sub-account-1",
        tenantOwnerId: "reseller-1",
      })
    })

    test("connected through the route's app is enqueued, whichever credential owner the lookup found", async () => {
      await deliverComment()

      expect(integrationQueueAdd).toHaveBeenCalledWith(
        "incomingComment",
        expect.objectContaining({ data: commentEvent.data }),
        undefined,
      )
    })

    test("connected through another app is dropped, never enqueued", async () => {
      resolveBinding.mockResolvedValue({
        workspaceId: "ws-1",
        integrationId: "int-1",
        pageAppId: "app-2",
        workspaceOwnerId: "sub-account-1",
        tenantOwnerId: "reseller-1",
      })

      await deliverComment()

      expect(integrationQueueAdd).not.toHaveBeenCalled()
    })
  })

  test("sanitizes secrets in logs and returns a generic client-facing error", async () => {
    threadsHandleRequest.mockRejectedValueOnce(
      new Error(
        "request failed https://graph.threads.com/v1.0/replies?access_token=super-secret&client_secret=ultra-secret",
      ),
    )

    const response = await handleWebhook("threads", request())

    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toEqual({
      message: "Failed to process Threads webhook",
    })
    const [payload] = loggerError.mock.calls[0] ?? []
    expect(loggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        err: expect.objectContaining({
          message: expect.stringContaining("[REDACTED]"),
        }),
        integrationType: "threads",
        status: 500,
      }),
      "Threads handleRequest failed",
    )
    expect(JSON.stringify(payload)).not.toContain("super-secret")
    expect(JSON.stringify(payload)).not.toContain("ultra-secret")
  })

  test("preserves 400 for invalid verification or signature-style webhook errors", async () => {
    threadsHandleRequest.mockRejectedValueOnce(
      new Error("Invalid webhook signature"),
    )

    const response = await handleWebhook("threads", request())

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      message: "Invalid Threads webhook request",
    })
    expect(loggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        err: expect.objectContaining({
          message: "Invalid webhook signature",
        }),
        integrationType: "threads",
        status: 400,
      }),
      "Threads handleRequest failed",
    )
  })
})
