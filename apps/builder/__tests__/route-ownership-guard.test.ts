// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  identify,
  resolveBinding,
  enqueue,
  warn,
  error,
  IntegrationNotFoundError,
} = vi.hoisted(() => ({
  identify: vi.fn(),
  resolveBinding: vi.fn(),
  enqueue: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  IntegrationNotFoundError: class extends Error {},
}))

vi.mock("@chatbotx.io/channel-registry/errors", () => ({
  IntegrationNotFoundError,
}))
vi.mock("@chatbotx.io/channel-registry/registry", () => ({
  integrationService: {
    identifyInboxAndIntegrationAuthFromIdentifier: identify,
  },
}))
vi.mock("@chatbotx.io/business", () => ({
  webhookRouteService: { resolveBinding },
  messageStatusBranchService: { continuesFlow: vi.fn() },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: {
    providerAccountEvent: "providerAccountEvent",
    messageStatus: "messageStatus",
    processLeadgen: "processLeadgen",
    processMarketingMessageWebhook: "processMarketingMessageWebhook",
  },
  enqueueIntegrationJob: enqueue,
}))
vi.mock("@/lib/lead-receipt-stamp", () => ({
  routeLeadgenDelivery: vi.fn(async (job: unknown) => job),
}))
vi.mock("@/lib/log", () => ({
  logger: { error, warn, info: vi.fn(), debug: vi.fn() },
}))

import { createRouteScopedQueue } from "@/lib/provider-account-route-scope"
import { ACCOUNT_BOUND_ROUTE } from "@/lib/route-ownership"

/** One job per channel that enters through the platform and custom-domain routes. */
const deliveries = {
  messenger: {
    name: "incomingMessage",
    job: {
      type: "incomingMessage",
      data: { integrationType: "messenger", integrationIdentifier: "acct-1" },
    },
  },
  "messenger marketing message": {
    name: "processMarketingMessageWebhook",
    job: {
      type: "processMarketingMessageWebhook",
      data: { pageId: "acct-1" },
    },
  },
  instagram: {
    name: "incomingComment",
    job: {
      type: "incomingComment",
      data: { integrationType: "instagram", integrationIdentifier: "acct-1" },
    },
  },
  whatsapp: {
    name: "incomingMessage",
    job: {
      type: "incomingMessage",
      data: {
        integrationType: "whatsapp",
        integrationIdentifier: "acct-1",
        phoneNumberId: "acct-1",
      },
    },
  },
  "whatsapp coexist": {
    name: "coexistWhatsappBuffer",
    job: { type: "coexistWhatsappBuffer", data: { phoneNumberId: "acct-1" } },
  },
  zalo: {
    name: "contactMarkAsRead",
    job: {
      type: "contactMarkAsRead",
      data: { integrationType: "zalo", integrationIdentifier: "acct-1" },
    },
  },
  threads: {
    name: "incomingComment",
    job: {
      type: "incomingComment",
      data: { integrationType: "threads", integrationIdentifier: "acct-1" },
    },
  },
} as const

/** The account: connected through app-1, in a root-tenant workspace owned by owner-1. */
const rootBinding = {
  workspaceId: "ws-1",
  integrationId: "int-1",
  pageAppId: "app-1",
  workspaceOwnerId: "owner-1",
  tenantOwnerId: null,
}
const platform = { kind: "platform", appId: "app-1" } as const
const ownerRoute = (ownerId: string, appId = "app-1") =>
  ({ kind: "credentialOwner", ownerId, appId }) as const

type Delivery = (typeof deliveries)[keyof typeof deliveries]
const deliver = (
  { name, job }: Delivery,
  routeScope: Parameters<typeof createRouteScopedQueue>[0],
) => createRouteScopedQueue(routeScope).add(name, job, undefined)

beforeEach(() => {
  vi.clearAllMocks()
  identify.mockResolvedValue({
    inbox: { workspaceId: "ws-1" },
    integrationRow: { id: "int-1", auth: { clientId: "app-1" } },
  })
  resolveBinding.mockResolvedValue(rootBinding)
})

describe.each(
  Object.entries(deliveries),
)("a %s delivery is processed only through the route that owns its account", (_channel, delivery) => {
  test("the credential owner of the workspace is processed", async () => {
    await deliver(delivery, ownerRoute("owner-1"))

    expect(enqueue).toHaveBeenCalledOnce()
  })

  test("a reseller's route is processed for a workspace in the reseller's tenant", async () => {
    resolveBinding.mockResolvedValue({
      ...rootBinding,
      workspaceOwnerId: "sub-account",
      tenantOwnerId: "reseller-1",
    })

    await deliver(delivery, ownerRoute("reseller-1"))

    expect(enqueue).toHaveBeenCalledOnce()
  })

  test("the platform route is processed for a reseller tenant's workspace that uses the platform app", async () => {
    resolveBinding.mockResolvedValue({
      ...rootBinding,
      workspaceOwnerId: "sub-account",
      tenantOwnerId: "reseller-1",
    })

    await deliver(delivery, platform)

    expect(enqueue).toHaveBeenCalledOnce()
  })

  test.each([
    ["another owner's route", ownerRoute("owner-2")],
    ["another app's route", ownerRoute("owner-1", "app-9")],
    ["the platform route of another app", { kind: "platform", appId: "app-9" }],
  ] as const)("%s is dropped, not enqueued", async (_name, routeScope) => {
    await deliver(delivery, routeScope)

    expect(enqueue).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        integrationIdentifier: "acct-1",
        workspaceId: "ws-1",
      }),
      "Channel delivery dropped: its route does not own the account",
    )
  })

  test("a legacy account that stored no app id is processed with a warning on the platform and owner routes", async () => {
    resolveBinding.mockResolvedValue({ ...rootBinding, pageAppId: null })

    await deliver(delivery, platform)
    await deliver(delivery, ownerRoute("owner-1"))

    expect(enqueue).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ integrationIdentifier: "acct-1" }),
      "Channel delivery accepted without an app match: the account stored no app id",
    )
  })

  test("another owner's route to a legacy account with no app id is still dropped", async () => {
    resolveBinding.mockResolvedValue({ ...rootBinding, pageAppId: null })

    await deliver(delivery, ownerRoute("owner-2"))

    expect(enqueue).not.toHaveBeenCalled()
  })
})

describe("route ownership at ingress", () => {
  test("an account that does not resolve is enqueued as before; any other failure is not swallowed", async () => {
    identify.mockRejectedValueOnce(new IntegrationNotFoundError("gone"))
    await deliver(deliveries.messenger, platform)
    expect(enqueue).toHaveBeenCalledOnce()

    identify.mockRejectedValueOnce(new Error("db down"))
    await expect(deliver(deliveries.messenger, platform)).rejects.toThrow(
      "db down",
    )
  })

  test("a batch of events for one account reads the account once", async () => {
    const queue = createRouteScopedQueue(platform)
    const { name, job } = deliveries.messenger

    await Promise.all([
      queue.add(name, job, undefined),
      queue.add(name, job, undefined),
      queue.add(name, job, undefined),
    ])

    expect(identify).toHaveBeenCalledOnce()
    expect(enqueue).toHaveBeenCalledTimes(3)
  })

  test("an Instagram account connected through the credential's legacy Instagram Login app is processed", async () => {
    resolveBinding.mockResolvedValue({ ...rootBinding, pageAppId: "legacy-1" })

    await createRouteScopedQueue(ownerRoute("owner-1"), ["legacy-1"]).add(
      deliveries.instagram.name,
      deliveries.instagram.job,
      undefined,
    )
    await createRouteScopedQueue(ownerRoute("owner-1")).add(
      deliveries.instagram.name,
      deliveries.instagram.job,
      undefined,
    )

    expect(enqueue).toHaveBeenCalledOnce()
  })

  test("a handler that acts without the queue asks the route whether it owns the account", async () => {
    const account = {
      integrationType: "whatsapp",
      integrationIdentifier: "acct-1",
    }

    await expect(
      createRouteScopedQueue(ownerRoute("owner-1")).ownsAccount(account),
    ).resolves.toBe(true)
    await expect(
      createRouteScopedQueue(ownerRoute("owner-2")).ownsAccount(account),
    ).resolves.toBe(false)
    expect(enqueue).not.toHaveBeenCalled()
  })

  test("a handler that acts without the queue does not own an account that does not resolve", async () => {
    identify.mockRejectedValue(new IntegrationNotFoundError("gone"))
    const account = {
      integrationType: "whatsapp",
      integrationIdentifier: "acct-1",
    }

    await expect(
      createRouteScopedQueue(platform).ownsAccount(account),
    ).resolves.toBe(false)
  })

  test("a job that names no account is dropped loudly", async () => {
    await createRouteScopedQueue(platform).add(
      "incomingMessage",
      { type: "incomingMessage", data: {} },
      undefined,
    )

    expect(enqueue).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalledOnce()
  })

  test("a manual integration route and an account-bound route are not judged here", async () => {
    await deliver(deliveries.whatsapp, {
      kind: "manualIntegration",
      integrationId: "int-1",
      workspaceId: "ws-1",
    })
    await deliver(deliveries.messenger, ACCOUNT_BOUND_ROUTE)

    expect(enqueue).toHaveBeenCalledTimes(2)
    expect(identify).not.toHaveBeenCalled()
  })

  test("leadgen keeps its own stamp and quarantine contract", async () => {
    await createRouteScopedQueue(ownerRoute("owner-2")).add(
      "processLeadgen",
      { type: "processLeadgen", data: {} },
      undefined,
    )

    expect(identify).not.toHaveBeenCalled()
  })
})
