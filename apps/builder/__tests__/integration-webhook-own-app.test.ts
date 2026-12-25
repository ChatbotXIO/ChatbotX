// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const findOwnerUserIdByWorkspaceId = vi.fn()
const findDecryptedForWebhook = vi.fn()
const identifyInboxAndIntegrationAuthFromIdentifier = vi.fn()
const integrationQueueAdd = vi.fn()
const messengerHandleRequest = vi.fn()
const tiktokHandleRequest = vi.fn()
const isCloud = vi.fn(() => true)

vi.mock("@chatbotx.io/business", () => ({
  connectionStateService: {},
  workspaceMemberService: { findOwnerUserIdByWorkspaceId },
  customDomainService: { findActiveByDomain: vi.fn() },
  lineIntegrationService: {},
  platformCredentialService: {
    findDecryptedForUser: vi.fn(),
    findDecryptedForWebhook,
    findDecryptedPlatform: vi.fn(),
  },
  tenantService: { findById: vi.fn() },
}))

vi.mock("@chatbotx.io/channel-registry/registry", () => ({
  integrationService: { identifyInboxAndIntegrationAuthFromIdentifier },
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: {
    providerAccountEvent: "providerAccountEvent",
    processMarketingMessageWebhook: "processMarketingMessageWebhook",
    messageStatus: "messageStatus",
  },
  enqueueIntegrationJob: (job: { type: string }, options: unknown) =>
    integrationQueueAdd(job.type, job, options),
  integrationQueue: { add: integrationQueueAdd },
}))

vi.mock("@/env", () => ({ isCloud }))
vi.mock("@/features/integration-telegram/queries", () => ({
  findIntegrationTelegramByBotId: vi.fn(),
}))
vi.mock("@/features/integration-tiktok/queries", () => ({
  findIntegrationTiktokByOpenId: vi.fn(),
}))
vi.mock("@/integration", () => ({
  integrations: {
    messenger: { name: "messenger", handleRequest: messengerHandleRequest },
    tiktok: { name: "tiktok", handleRequest: tiktokHandleRequest },
  },
}))
vi.mock("@/lib/log", () => ({
  logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))
vi.mock("@/lib/oauth-broker", () => ({ isBrokerHost: () => false }))
vi.mock("next/navigation", () => ({
  notFound: () => new Response(null, { status: 404 }),
}))
vi.mock("../src/app/integrations/[...integration]/callback", () => ({
  handleCallback: vi.fn(),
}))

const { handleWebhook } = await import(
  "../src/app/integrations/[...integration]/webhook"
)

const asNextRequest = (url: string) =>
  Object.assign(new Request(url), { nextUrl: new URL(url) }) as never

const ownAppCredential = {
  type: "metaOwnApp",
  userId: "owner-1",
  config: { clientId: "own-app", clientSecret: "own-secret" },
}

const incomingMessageJob = {
  type: "incomingMessage",
  data: {
    integrationIdentifier: "page-1",
    integrationType: "messenger",
    payload: {},
  },
}

/** What Messenger's producer enqueues for a marketing-message event: the Page id only. */
const marketingMessageJob = {
  type: "processMarketingMessageWebhook",
  data: {
    pageId: "page-1",
    field: "marketing_message_delivered",
    value: { field: "marketing_message_delivered" },
  },
}

/** Runs one webhook delivery whose handler enqueues `job`, through the credential route. */
const deliver = async (job: { type: string }, credentialId = "cred-1") => {
  messengerHandleRequest.mockImplementationOnce(async ({ queue }) => {
    await queue.add(job.type, job)
    return "ok"
  })
  return await handleWebhook(
    "messenger",
    asNextRequest(
      `http://localhost/integrations/messenger/webhook/c/${credentialId}`,
    ),
    credentialId,
  )
}

const destination = (
  auth: { clientId: string },
  workspaceId = "workspace-1",
) => ({
  inbox: { workspaceId },
  integrationRow: { auth },
})

beforeEach(() => {
  vi.clearAllMocks()
  isCloud.mockReturnValue(true)
  // Reset, not just cleared: a delivery rejected before the handler runs leaves its one-shot implementation queued.
  messengerHandleRequest.mockReset()
  messengerHandleRequest.mockResolvedValue("ok")
  findOwnerUserIdByWorkspaceId.mockResolvedValue("owner-1")
})

describe("credential-scoped Messenger webhook: accepted credential types", () => {
  test("a Messenger route accepts a Messenger or an own-app credential", async () => {
    findDecryptedForWebhook.mockResolvedValue(ownAppCredential)

    await deliver(incomingMessageJob)

    expect(findDecryptedForWebhook).toHaveBeenCalledWith({
      id: "cred-1",
      types: ["messenger", "metaOwnApp"],
    })
  })

  test("another integration's route accepts only its own type", async () => {
    findDecryptedForWebhook.mockResolvedValue(undefined)

    await handleWebhook(
      "tiktok",
      asNextRequest("http://localhost/integrations/tiktok/webhook/c/cred-1"),
      "cred-1",
    ).catch(() => undefined)

    expect(findDecryptedForWebhook).toHaveBeenCalledWith({
      id: "cred-1",
      types: ["tiktok"],
    })
  })

  test("a credential no owner holds is not configured", async () => {
    findDecryptedForWebhook.mockResolvedValue({
      ...ownAppCredential,
      userId: null,
    })

    const response = await deliver(incomingMessageJob)

    expect(response.status).toBe(404)
    expect(messengerHandleRequest).not.toHaveBeenCalled()
  })

  test("a self-hosted install has no credential-scoped route", async () => {
    isCloud.mockReturnValue(false)

    const response = await deliver(incomingMessageJob)

    expect(response.status).toBe(404)
    expect(findDecryptedForWebhook).not.toHaveBeenCalled()
  })

  test("an own-app credential without an app id is not configured", async () => {
    findDecryptedForWebhook.mockResolvedValue({
      ...ownAppCredential,
      config: { clientSecret: "own-secret" },
    })

    const response = await deliver(incomingMessageJob)

    expect(response.status).toBe(404)
    expect(messengerHandleRequest).not.toHaveBeenCalled()
  })
})

describe("an own-app route binds a delivery to its app", () => {
  beforeEach(() => {
    findDecryptedForWebhook.mockResolvedValue(ownAppCredential)
  })

  test("enqueues a job for a Page connected through this app", async () => {
    identifyInboxAndIntegrationAuthFromIdentifier.mockResolvedValue(
      destination({ clientId: "own-app" }),
    )

    await deliver(incomingMessageJob)

    expect(integrationQueueAdd).toHaveBeenCalledTimes(1)
  })

  test("drops a job for a Page of the same owner connected through another app", async () => {
    identifyInboxAndIntegrationAuthFromIdentifier.mockResolvedValue(
      destination({ clientId: "second-app" }),
    )

    await deliver(incomingMessageJob)

    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("drops a job for another owner's Page even with the same app id", async () => {
    findOwnerUserIdByWorkspaceId.mockResolvedValue("owner-2")
    identifyInboxAndIntegrationAuthFromIdentifier.mockResolvedValue(
      destination({ clientId: "own-app" }),
    )

    await deliver(incomingMessageJob)

    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("routes a marketing-message job by its Page id: enqueued for this app's Page", async () => {
    identifyInboxAndIntegrationAuthFromIdentifier.mockResolvedValue(
      destination({ clientId: "own-app" }),
    )

    await deliver(marketingMessageJob)

    expect(identifyInboxAndIntegrationAuthFromIdentifier).toHaveBeenCalledWith(
      "messenger",
      "page-1",
    )
    expect(integrationQueueAdd).toHaveBeenCalledTimes(1)
  })

  test("drops a marketing-message job for a Page connected through another app", async () => {
    identifyInboxAndIntegrationAuthFromIdentifier.mockResolvedValue(
      destination({ clientId: "second-app" }),
    )

    await deliver(marketingMessageJob)

    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("drops a marketing-message job for another owner's Page", async () => {
    findOwnerUserIdByWorkspaceId.mockResolvedValue("owner-2")
    identifyInboxAndIntegrationAuthFromIdentifier.mockResolvedValue(
      destination({ clientId: "own-app" }),
    )

    await deliver(marketingMessageJob)

    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("drops a provider account event: it names no Page to match", async () => {
    await deliver({
      type: "providerAccountEvent",
      data: { integrationType: "whatsapp" },
    } as never)

    expect(integrationQueueAdd).not.toHaveBeenCalled()
    expect(identifyInboxAndIntegrationAuthFromIdentifier).not.toHaveBeenCalled()
  })
})

describe("a Messenger credential route is unchanged", () => {
  test("enqueues a job for any Page of the owner whatever its app", async () => {
    findDecryptedForWebhook.mockResolvedValue({
      type: "messenger",
      userId: "owner-1",
      config: { clientId: "reseller-app", clientSecret: "secret" },
    })
    identifyInboxAndIntegrationAuthFromIdentifier.mockResolvedValue(
      destination({ clientId: "some-other-app" }),
    )

    await deliver(incomingMessageJob)

    expect(integrationQueueAdd).toHaveBeenCalledTimes(1)
  })
})

describe("manualIntegration (unsigned webhooks) on a credential route", () => {
  const configPassed = () =>
    messengerHandleRequest.mock.calls[0]?.[0].config as {
      manualIntegration?: boolean
    }

  test("is passed for an own-app credential", async () => {
    findDecryptedForWebhook.mockResolvedValue(ownAppCredential)

    await deliver(incomingMessageJob)

    expect(configPassed().manualIntegration).toBe(true)
  })

  test("is never passed for a Messenger credential, even when its stored settings claim it", async () => {
    findDecryptedForWebhook.mockResolvedValue({
      type: "messenger",
      userId: "owner-1",
      config: {
        clientId: "reseller-app",
        clientSecret: "",
        manualIntegration: true,
      },
    })

    await deliver(incomingMessageJob)

    expect(configPassed().manualIntegration).toBe(false)
  })
})
