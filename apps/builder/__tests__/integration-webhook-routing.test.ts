// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const findIntegrationTelegramByBotId = vi.fn()
const findIntegrationTiktokByOpenId = vi.fn()
const telegramHandleRequest = vi.fn()
const tiktokHandleRequest = vi.fn()
const markUnhealthyByIdentifier = vi.fn()
const markLegacyInboxUnhealthy = vi.fn()
const findOwnerUserIdByWorkspaceId = vi.fn()
const findDecryptedForUser = vi.fn()
const findDecryptedForWebhook = vi.fn()
const findDecryptedPlatform = vi.fn()
const findActiveCustomDomain = vi.fn()
const findTenant = vi.fn()
const identifyInboxAndIntegrationAuthFromIdentifier = vi.fn()
const integrationQueueAdd = vi.fn()
const messengerHandleRequest = vi.fn()
const isCloud = vi.fn(() => false)
const isBrokerHost = vi.fn<(host: string) => boolean>(() => false)

vi.mock("@chatbotx.io/business", () => ({
  connectionStateService: {
    markUnhealthyByIdentifier,
    markLegacyInboxUnhealthy,
  },
  workspaceMemberService: { findOwnerUserIdByWorkspaceId },
  customDomainService: { findActiveByDomain: findActiveCustomDomain },
  platformCredentialService: {
    findDecryptedForUser,
    findDecryptedForWebhook,
    findDecryptedPlatform,
  },
  tenantService: { findById: findTenant },
}))

vi.mock("@chatbotx.io/channel-registry/registry", () => ({
  integrationService: { identifyInboxAndIntegrationAuthFromIdentifier },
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

vi.mock("@/env", () => ({ isCloud }))

vi.mock("@/features/integration-telegram/queries", () => ({
  findIntegrationTelegramByBotId,
}))

vi.mock("@/features/integration-tiktok/queries", () => ({
  findIntegrationTiktokByOpenId,
}))

vi.mock("@/integration", () => ({
  integrations: {
    messenger: { name: "messenger", handleRequest: messengerHandleRequest },
    telegram: { name: "telegram", handleRequest: telegramHandleRequest },
    tiktok: { name: "tiktok", handleRequest: tiktokHandleRequest },
  },
}))

vi.mock("@/lib/log", () => ({
  logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))

vi.mock("@/lib/oauth-broker", () => ({ isBrokerHost }))

vi.mock("next/navigation", () => ({
  notFound: () => new Response(null, { status: 404 }),
}))

vi.mock("../src/app/integrations/[...integration]/callback", () => ({
  handleCallback: vi.fn(),
}))

// Dynamic import: loads the module under test only after every `vi.mock`
// above has registered, matching the convention used by the sibling
// freeze/webhook-log tests in this directory.
const [{ GET }, { handleWebhook }] = await Promise.all([
  import("../src/app/integrations/[...integration]/route"),
  import("../src/app/integrations/[...integration]/webhook"),
])

const asNextRequest = (url: string, body?: string) => {
  const request = new Request(url, body ? { method: "POST", body } : undefined)
  return Object.assign(request, { nextUrl: new URL(url) }) as never
}

beforeEach(() => {
  vi.clearAllMocks()
  isCloud.mockReturnValue(false)
  isBrokerHost.mockReturnValue(false)
  messengerHandleRequest.mockResolvedValue("ok")
  telegramHandleRequest.mockResolvedValue("ok")
  tiktokHandleRequest.mockResolvedValue("ok")
  findOwnerUserIdByWorkspaceId.mockResolvedValue("owner-1")
  identifyInboxAndIntegrationAuthFromIdentifier.mockResolvedValue({
    inbox: { workspaceId: "workspace-1" },
  })
})

// These cover the route-level HTTP contract for the Telegram and TikTok
// branches of `handleWebhook`: entrypoint resolution, 400/404 short-circuits,
// and the shape of the config forwarded to the integration's `handleRequest`.
// Freeze/worker-guard behavior is covered separately — see
// `packages/business/__tests__/with-blocked-owner-guard.test.ts` and
// `apps/worker/__tests__/resolve-workspace-id.test.ts` — this file no longer
// needs to mock the freeze check because the route stopped calling it.
describe("telegram webhook routing", () => {
  test("400s when the botId query param is missing", async () => {
    const response = await handleWebhook(
      "telegram",
      asNextRequest("http://localhost/integrations/telegram"),
    )

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      message: "Missing botId query param",
    })
    expect(telegramHandleRequest).not.toHaveBeenCalled()
  })

  test("404s when no bot is registered for the botId", async () => {
    findIntegrationTelegramByBotId.mockResolvedValue(undefined)

    const response = await handleWebhook(
      "telegram",
      asNextRequest("http://localhost/integrations/telegram?botId=bot-1"),
    )

    expect(response.status).toBe(404)
    expect(telegramHandleRequest).not.toHaveBeenCalled()
  })

  test("forwards the resolved botId and webhookSecretToken as config", async () => {
    findIntegrationTelegramByBotId.mockResolvedValue({
      auth: {
        metadata: { webhookSecretToken: "expected-token" },
        secretText: "secret",
      },
      botId: "bot-1",
      workspaceId: "workspace-1",
    })

    await handleWebhook(
      "telegram",
      asNextRequest("http://localhost/integrations/telegram?botId=bot-1"),
    )

    expect(telegramHandleRequest).toHaveBeenCalledOnce()
    const props = telegramHandleRequest.mock.calls[0]?.[0]
    expect(props.config).toEqual(
      expect.objectContaining({
        botId: "bot-1",
        webhookSecretToken: "expected-token",
      }),
    )
  })
})

describe("credential-scoped webhook routing", () => {
  test("404s for a credential-scoped webhook on a non-cloud install", async () => {
    const response = await handleWebhook(
      "messenger",
      asNextRequest("http://localhost/integrations/messenger/webhook"),
      "credential-1",
    )

    expect(response.status).toBe(404)
    expect(findDecryptedForWebhook).not.toHaveBeenCalled()
    expect(messengerHandleRequest).not.toHaveBeenCalled()
  })

  test("routes a stored credential-scoped webhook after an entitlement downgrade", async () => {
    isCloud.mockReturnValue(true)
    findDecryptedForWebhook.mockResolvedValue({
      config: { clientId: "client-1", clientSecret: "secret-1" },
      userId: "owner-1",
    })

    const response = await handleWebhook(
      "messenger",
      asNextRequest(
        "http://localhost/integrations/messenger/webhook/c/credential-1",
      ),
      "credential-1",
    )

    expect(response.status).toBe(200)
    expect(messengerHandleRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          clientId: "client-1",
          clientSecret: "secret-1",
        }),
      }),
    )
    expect(
      new URL(messengerHandleRequest.mock.calls[0]?.[0].req.url).pathname,
    ).toBe("/integrations/messenger/webhook")
  })

  test.each([
    {
      route: "a /c/<id> credential",
      finder: findDecryptedForWebhook,
      credentialId: "credential-1",
    },
    {
      route: "the broker host's platform credential",
      finder: findDecryptedPlatform,
      domain: "broker.example.com",
    },
    {
      route: "a custom domain's own credential",
      finder: findDecryptedForUser,
      domain: "reseller.example.com",
    },
    {
      route: "the self-hosted platform credential",
      finder: findDecryptedPlatform,
      selfHosted: true,
    },
  ])("hands $route's webhook secret proof to the integration", async ({
    finder,
    credentialId,
    domain,
    selfHosted,
  }) => {
    const webhookSecretProof = {
      isProven: true,
      isCurrentlyProven: vi.fn(),
      markProven: vi.fn(),
    }
    const credential = {
      config: { clientId: "client-1", webhookSecretProof: "from settings" },
      userId: "owner-1",
      webhookSecretProof,
    }
    isCloud.mockReturnValue(!selfHosted)
    // Only the finder this route must use returns the credential.
    finder.mockResolvedValue(credential)
    findActiveCustomDomain.mockResolvedValue({ tenantId: "tenant-1" })
    findTenant.mockResolvedValue({ ownerId: "reseller-1", status: "active" })
    isBrokerHost.mockImplementation(
      (host: string) => host === "broker.example.com",
    )
    const url = "http://localhost/integrations/messenger/webhook"
    const request = Object.assign(
      new Request(
        url,
        domain ? { headers: { "x-domain": domain } } : undefined,
      ),
      { nextUrl: new URL(url) },
    ) as never

    await handleWebhook("messenger", request, credentialId)

    expect(
      messengerHandleRequest.mock.calls[0]?.[0].config.webhookSecretProof,
    ).toBe(webhookSecretProof)
  })

  test("a credential with no app id has no scope to judge deliveries against, so every route fails closed", async () => {
    isCloud.mockReturnValue(true)
    findDecryptedForWebhook.mockResolvedValue({
      config: { clientSecret: "secret-1" },
      userId: "owner-1",
    })
    findActiveCustomDomain.mockResolvedValue({ tenantId: "tenant-1" })
    findTenant.mockResolvedValue({ ownerId: "reseller-1", status: "active" })
    findDecryptedForUser.mockResolvedValue({
      config: { clientSecret: "secret-1" },
      userId: "reseller-1",
    })

    const credentialRoute = await handleWebhook(
      "messenger",
      asNextRequest(
        "http://localhost/integrations/messenger/webhook/c/credential-1",
      ),
      "credential-1",
    )
    const customDomainRoute = await handleWebhook(
      "messenger",
      Object.assign(
        new Request("http://localhost/integrations/messenger/webhook", {
          headers: { "x-domain": "reseller.example.com" },
        }),
        { nextUrl: new URL("http://localhost/integrations/messenger/webhook") },
      ) as never,
    )

    expect(credentialRoute.status).toBe(404)
    expect(customDomainRoute.status).toBe(404)
    expect(messengerHandleRequest).not.toHaveBeenCalled()
  })

  test("uses only an own credential for a custom-domain webhook", async () => {
    isCloud.mockReturnValue(true)
    findActiveCustomDomain.mockResolvedValue({ tenantId: "tenant-1" })
    findTenant.mockResolvedValue({ ownerId: "reseller-1", status: "active" })
    findDecryptedForUser.mockResolvedValue({
      config: { clientId: "client-1", clientSecret: "secret-1" },
      userId: "reseller-1",
    })

    const response = await handleWebhook(
      "messenger",
      Object.assign(
        new Request("http://localhost/integrations/messenger/webhook", {
          headers: { "x-domain": "reseller.example.com" },
        }),
        { nextUrl: new URL("http://localhost/integrations/messenger/webhook") },
      ) as never,
    )

    expect(response.status).toBe(200)
    expect(findDecryptedForUser).toHaveBeenCalledWith({
      userId: "reseller-1",
      type: "messenger",
      requireOwnCredential: true,
    })
  })

  describe("provider account events", () => {
    const accountEventJob = {
      type: "providerAccountEvent",
      data: {
        integrationType: "whatsapp",
        account: { kind: "businessAccount", id: "waba-1" },
        event: "revoked",
      },
    }

    const sendAccountEventThroughRoute = async (credentialId?: string) => {
      messengerHandleRequest.mockImplementationOnce(async ({ queue }) => {
        await queue.add("providerAccountEvent", accountEventJob, {
          jobId: "provider-account-whatsapp-waba-1-revoked-1-abc",
        })
        return "ok"
      })
      await handleWebhook(
        "messenger",
        asNextRequest("http://localhost/integrations/messenger/webhook"),
        credentialId,
      )
    }

    test("a credential-scoped route stamps its owner and skips the inbox ownership check", async () => {
      isCloud.mockReturnValue(true)
      findDecryptedForWebhook.mockResolvedValue({
        config: { clientId: "client-1", clientSecret: "secret-1" },
        userId: "owner-1",
      })

      await sendAccountEventThroughRoute("credential-1")

      expect(
        identifyInboxAndIntegrationAuthFromIdentifier,
      ).not.toHaveBeenCalled()
      expect(integrationQueueAdd).toHaveBeenCalledWith(
        "providerAccountEvent",
        expect.objectContaining({
          data: expect.objectContaining({
            routeScope: {
              kind: "credentialOwner",
              ownerId: "owner-1",
              appId: "client-1",
            },
          }),
        }),
        {
          jobId: "provider-account-whatsapp-waba-1-revoked-1-abc-owner-owner-1",
        },
      )
    })

    test("the platform route stamps the platform scope", async () => {
      findDecryptedPlatform.mockResolvedValue({
        config: { clientId: "client-1", clientSecret: "secret-1" },
      })

      await sendAccountEventThroughRoute()

      expect(integrationQueueAdd).toHaveBeenCalledWith(
        "providerAccountEvent",
        expect.objectContaining({
          data: expect.objectContaining({
            routeScope: { kind: "platform", appId: "client-1" },
          }),
        }),
        { jobId: "provider-account-whatsapp-waba-1-revoked-1-abc-platform" },
      )
    })
  })

  test("drops credential-scoped jobs for another owner's inbox", async () => {
    isCloud.mockReturnValue(true)
    findDecryptedForWebhook.mockResolvedValue({
      config: { clientId: "client-1", clientSecret: "secret-1" },
      userId: "owner-1",
    })
    findOwnerUserIdByWorkspaceId.mockResolvedValue("owner-2")
    messengerHandleRequest.mockImplementationOnce(async ({ queue }) => {
      await queue.add("incomingMessage", {
        type: "incomingMessage",
        data: {
          integrationIdentifier: "page-1",
          integrationType: "messenger",
          payload: {},
        },
      })
      return "ok"
    })

    await expect(
      handleWebhook(
        "messenger",
        asNextRequest(
          "http://localhost/integrations/messenger/webhook/c/credential-1",
        ),
        "credential-1",
      ),
    ).resolves.toMatchObject({ status: 200 })

    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("validates a repeated credential-scoped inbox identifier once", async () => {
    isCloud.mockReturnValue(true)
    findDecryptedForWebhook.mockResolvedValue({
      config: { clientId: "client-1", clientSecret: "secret-1" },
      userId: "owner-1",
    })
    messengerHandleRequest.mockImplementationOnce(async ({ queue }) => {
      const payload = {
        type: "incomingMessage",
        data: {
          integrationIdentifier: "page-1",
          integrationType: "messenger",
          payload: {},
        },
      }
      await queue.add("incomingMessage", payload)
      await queue.add("incomingMessage", payload)
      return "ok"
    })

    await expect(
      handleWebhook(
        "messenger",
        asNextRequest(
          "http://localhost/integrations/messenger/webhook/c/credential-1",
        ),
        "credential-1",
      ),
    ).resolves.toMatchObject({ status: 200 })

    expect(identifyInboxAndIntegrationAuthFromIdentifier).toHaveBeenCalledOnce()
    expect(findOwnerUserIdByWorkspaceId).toHaveBeenCalledOnce()
    expect(integrationQueueAdd).toHaveBeenCalledTimes(2)
  })

  test("404s for a credential-scoped Threads webhook", async () => {
    const response = await handleWebhook(
      "threads",
      asNextRequest("http://localhost/integrations/threads/webhook"),
      "credential-1",
    )

    expect(response.status).toBe(404)
  })

  test("404s for a credential-scoped webhook with extra path segments", async () => {
    const response = await GET(
      asNextRequest(
        "http://localhost/integrations/messenger/webhook/c/credential-1/extra",
      ),
      {
        params: Promise.resolve({
          integration: ["messenger", "webhook", "c", "credential-1", "extra"],
        }),
      },
    )

    expect(response.status).toBe(404)
  })
})

describe("tiktok webhook routing", () => {
  test("400s on an empty body", async () => {
    const response = await handleWebhook(
      "tiktok",
      asNextRequest("http://localhost/integrations/tiktok", ""),
    )

    expect(response.status).toBe(400)
    expect(tiktokHandleRequest).not.toHaveBeenCalled()
  })

  test("400s when user_openid is missing from the payload", async () => {
    const response = await handleWebhook(
      "tiktok",
      asNextRequest(
        "http://localhost/integrations/tiktok",
        JSON.stringify({ event: "im_receive_msg" }),
      ),
    )

    expect(response.status).toBe(400)
    expect(tiktokHandleRequest).not.toHaveBeenCalled()
  })

  test("rejects an unknown open id exactly like a bad signature (no openId oracle)", async () => {
    findIntegrationTiktokByOpenId.mockResolvedValue(undefined)

    const response = await handleWebhook(
      "tiktok",
      asNextRequest(
        "http://localhost/integrations/tiktok",
        JSON.stringify({ event: "im_receive_msg", user_openid: "open-1" }),
      ),
    )

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      message: "Invalid or missing webhook signature",
    })
    expect(tiktokHandleRequest).not.toHaveBeenCalled()
  })

  test("does not resolve the workspace owner for a non-revocation event", async () => {
    findIntegrationTiktokByOpenId.mockResolvedValue({
      auth: {
        clientId: "id",
        clientSecret: "secret",
        redirectUrl: "https://x",
      },
      inboxId: "inbox-1",
      openId: "open-1",
      workspaceId: "workspace-1",
    })

    const response = await handleWebhook(
      "tiktok",
      asNextRequest(
        "http://localhost/integrations/tiktok",
        JSON.stringify({ event: "im_receive_msg", user_openid: "open-1" }),
      ),
    )

    expect(response.status).toBe(200)
    expect(findOwnerUserIdByWorkspaceId).not.toHaveBeenCalled()
  })

  test("hands the TikTok handler a queue that enqueues through enqueueIntegrationJob, so echoes can be routed to low", async () => {
    findIntegrationTiktokByOpenId.mockResolvedValue({
      auth: {
        clientId: "id",
        clientSecret: "secret",
        redirectUrl: "https://x",
      },
      inboxId: "inbox-1",
      openId: "open-1",
      workspaceId: "workspace-1",
    })

    await handleWebhook(
      "tiktok",
      asNextRequest(
        "http://localhost/integrations/tiktok",
        JSON.stringify({ event: "im_send_msg", user_openid: "open-1" }),
      ),
    )

    const [{ queue }] = tiktokHandleRequest.mock.calls[0] as [
      { queue: { add: (...args: unknown[]) => Promise<unknown> } },
    ]
    const echoJob = { type: "incomingMessageEcho", data: {} }
    await queue.add("incomingMessageEcho", echoJob, { delay: 2000 })

    expect(integrationQueueAdd).toHaveBeenCalledWith(
      "incomingMessageEcho",
      echoJob,
      { delay: 2000 },
    )
  })

  test("routes authorization.removed to connectionStateService.markUnhealthyByIdentifier with the resolved workspace owner (regression: previously 500'd with no ownerId)", async () => {
    findIntegrationTiktokByOpenId.mockResolvedValue({
      auth: {
        clientId: "id",
        clientSecret: "secret",
        redirectUrl: "https://x",
      },
      inboxId: "inbox-1",
      openId: "open-1",
      workspaceId: "workspace-1",
    })

    markUnhealthyByIdentifier.mockResolvedValueOnce({ id: "conn-1" })
    const response = await handleWebhook(
      "tiktok",
      asNextRequest(
        "http://localhost/integrations/tiktok",
        JSON.stringify({
          event: "authorization.removed",
          user_openid: "open-1",
        }),
      ),
    )

    expect(await response.text()).toBe("ok")
    expect(tiktokHandleRequest).toHaveBeenCalledTimes(1)
    expect(findOwnerUserIdByWorkspaceId).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
    })
    expect(markUnhealthyByIdentifier).toHaveBeenCalledWith({
      provider: "tiktok",
      identifier: "open-1",
      reason: "token_revoked",
      ownerId: "owner-1",
      workspaceId: "workspace-1",
    })
  })

  test("falls back to connectionStateService.markLegacyInboxUnhealthy when no Connection row matches (regression: avoid double-releasing channels quota via inboxService.disconnect)", async () => {
    findIntegrationTiktokByOpenId.mockResolvedValue({
      auth: {
        clientId: "id",
        clientSecret: "secret",
        redirectUrl: "https://x",
      },
      inboxId: "inbox-1",
      openId: "open-1",
      workspaceId: "workspace-1",
    })

    markUnhealthyByIdentifier.mockResolvedValueOnce(null)
    const response = await handleWebhook(
      "tiktok",
      asNextRequest(
        "http://localhost/integrations/tiktok",
        JSON.stringify({
          event: "authorization.removed",
          user_openid: "open-1",
        }),
      ),
    )

    expect(response.status).toBe(200)
    expect(await response.text()).toBe("ok")
    expect(tiktokHandleRequest).toHaveBeenCalledTimes(1)
    expect(markLegacyInboxUnhealthy).toHaveBeenCalledWith({
      inboxId: "inbox-1",
      workspaceId: "workspace-1",
      reason: "token_revoked",
    })
  })

  test("does not change state for an unsigned authorization.removed (F1)", async () => {
    findIntegrationTiktokByOpenId.mockResolvedValue({
      auth: {
        clientId: "id",
        clientSecret: "secret",
        redirectUrl: "https://x",
      },
      inboxId: "inbox-1",
      openId: "open-1",
      workspaceId: "workspace-1",
    })
    tiktokHandleRequest.mockRejectedValueOnce(
      new Error("Invalid or missing webhook signature"),
    )

    const response = await handleWebhook(
      "tiktok",
      asNextRequest(
        "http://localhost/integrations/tiktok",
        JSON.stringify({
          event: "authorization.removed",
          user_openid: "open-1",
        }),
      ),
    )

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      message: "Invalid or missing webhook signature",
    })
    expect(markUnhealthyByIdentifier).not.toHaveBeenCalled()
    expect(markLegacyInboxUnhealthy).not.toHaveBeenCalled()
  })
})

describe("credential-scoped TikTok webhook routing", () => {
  test("normalizes the broker route before dispatching to TikTok", async () => {
    isCloud.mockReturnValue(true)
    findDecryptedForWebhook.mockResolvedValue({
      config: { clientId: "client-1", clientSecret: "secret-1" },
      userId: "owner-1",
    })
    findIntegrationTiktokByOpenId.mockResolvedValue({
      auth: {
        clientId: "id",
        clientSecret: "secret",
        redirectUrl: "https://x",
      },
      inboxId: "inbox-1",
      openId: "open-1",
      workspaceId: "workspace-1",
    })

    const response = await handleWebhook(
      "tiktok",
      asNextRequest(
        "http://localhost/integrations/tiktok/webhook/c/credential-1",
        JSON.stringify({ event: "im_receive_msg", user_openid: "open-1" }),
      ),
      "credential-1",
    )

    expect(response.status).toBe(200)
    expect(
      new URL(tiktokHandleRequest.mock.calls[0]?.[0].req.url).pathname,
    ).toBe("/integrations/tiktok/webhook")
  })

  test("does not mutate another owner's TikTok connection", async () => {
    isCloud.mockReturnValue(true)
    findDecryptedForWebhook.mockResolvedValue({
      config: { clientId: "client-1", clientSecret: "secret-1" },
      userId: "owner-1",
    })
    findIntegrationTiktokByOpenId.mockResolvedValue({
      auth: {
        clientId: "id",
        clientSecret: "secret",
        redirectUrl: "https://x",
      },
      inboxId: "inbox-2",
      openId: "open-2",
      workspaceId: "workspace-2",
    })
    findOwnerUserIdByWorkspaceId.mockResolvedValue("owner-2")

    const response = await handleWebhook(
      "tiktok",
      asNextRequest(
        "http://localhost/integrations/tiktok/webhook/c/credential-1",
        JSON.stringify({
          event: "authorization.removed",
          user_openid: "open-2",
        }),
      ),
      "credential-1",
    )

    expect(response.status).toBe(404)
    expect(markUnhealthyByIdentifier).not.toHaveBeenCalled()
    expect(tiktokHandleRequest).not.toHaveBeenCalled()
  })
})
