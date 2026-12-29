// @vitest-environment node

import { createHmac } from "node:crypto"
import type * as MessengerIntegration from "@chatbotx.io/integration-messenger"
import { beforeEach, describe, expect, test, vi } from "vitest"

const findDecryptedForWebhook = vi.fn()
const findOwnerUserIdByWorkspaceId = vi.fn()
const resolveBinding = vi.fn()
const integrationQueueAdd = vi.fn()
const acceptLeadgenAtIngress = vi.fn()
const identifyInboxAndIntegrationAuthFromIdentifier = vi.fn()

vi.mock("@chatbotx.io/business", () => ({
  connectionStateService: {
    markLegacyInboxUnhealthy: vi.fn(),
    markUnhealthyByIdentifier: vi.fn(),
  },
  customDomainService: { findActiveByDomain: vi.fn() },
  messageStatusBranchService: { continuesFlow: vi.fn() },
  platformCredentialService: {
    findDecryptedForWebhook,
    findDecryptedPlatform: vi.fn(),
    findDecryptedForUser: vi.fn(),
  },
  tenantService: { findById: vi.fn() },
  webhookRouteService: { resolveBinding },
  workspaceMemberService: { findOwnerUserIdByWorkspaceId },
}))
vi.mock("@chatbotx.io/business/ads-lead/ingress", () => ({
  acceptLeadgenAtIngress,
}))
vi.mock("@chatbotx.io/channel-registry/registry", () => ({
  integrationService: { identifyInboxAndIntegrationAuthFromIdentifier },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: {
    providerAccountEvent: "providerAccountEvent",
    messageStatus: "messageStatus",
    processLeadgen: "processLeadgen",
  },
  enqueueIntegrationJob: (job: { type: string }, options: unknown) =>
    integrationQueueAdd(job.type, job, options),
  integrationQueue: { add: integrationQueueAdd },
}))
vi.mock("@/env", () => ({ isCloud: () => true }))
vi.mock("@/features/integration-telegram/queries", () => ({
  findIntegrationTelegramByBotId: vi.fn(),
}))
vi.mock("@/features/integration-tiktok/queries", () => ({
  findIntegrationTiktokByOpenId: vi.fn(),
}))
vi.mock("@/lib/log", () => ({
  logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))
vi.mock("@/lib/oauth-broker", () => ({ isBrokerHost: () => false }))
vi.mock("@/lib/webhook-log", () => ({
  logWebhookRequestBody: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("@/integration", async () => {
  const messenger = await vi.importActual<typeof MessengerIntegration>(
    "@chatbotx.io/integration-messenger",
  )
  return { integrations: { messenger: messenger.integration } }
})

const { handleWebhook } = await import(
  "../src/app/integrations/[...integration]/webhook"
)

const CLIENT_SECRET = "secret"

const deliver = async (...leadgenIds: string[]) => {
  const body = JSON.stringify({
    object: "page",
    entry: [
      {
        id: "page-1",
        time: 1_700_000_000,
        changes: leadgenIds.map((leadgenId) => ({
          field: "leadgen",
          value: { leadgen_id: leadgenId, form_id: "2001", page_id: "page-1" },
        })),
      },
    ],
  })
  const signature = `sha256=${createHmac("sha256", CLIENT_SECRET).update(body).digest("hex")}`
  const url =
    "https://broker.test/integrations/messenger/webhook/c/credential-1"
  const request = Object.assign(
    new Request(url, {
      body,
      headers: { "x-hub-signature-256": signature },
      method: "POST",
    }),
    { nextUrl: new URL(url) },
  ) as never
  return await handleWebhook("messenger", request, "credential-1")
}

describe("a lead delivery through the real Messenger webhook route", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findDecryptedForWebhook.mockResolvedValue({
      config: {
        clientId: "messenger-app",
        clientSecret: CLIENT_SECRET,
        verifyToken: "verify-token",
      },
      userId: "owner-1",
    })
    findOwnerUserIdByWorkspaceId.mockResolvedValue("owner-1")
    identifyInboxAndIntegrationAuthFromIdentifier.mockResolvedValue({
      inbox: { workspaceId: "workspace-1" },
      integrationRow: {
        id: "integration-1",
        auth: { clientId: "messenger-app" },
      },
    })
    resolveBinding.mockResolvedValue({
      workspaceId: "workspace-1",
      integrationId: "integration-1",
      pageAppId: "messenger-app",
      workspaceOwnerId: "owner-1",
      tenantOwnerId: null,
    })
    acceptLeadgenAtIngress.mockResolvedValue({ kind: "stored" })
  })

  test("is stored as a receipt before the vendor gets its 200, and nothing is queued", async () => {
    const response = await deliver("1001")

    expect(response.status).toBe(200)
    expect(acceptLeadgenAtIngress).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        state: "received",
        data: expect.objectContaining({ leadgenId: "1001" }),
      }),
    )
    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("a storage failure answers 503 so Meta redelivers, and nothing is queued", async () => {
    acceptLeadgenAtIngress.mockRejectedValue(new Error("db down"))

    const response = await deliver("1001")

    expect(response.status).toBe(503)
    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("a failed ownership read is a 503 too, so a lead is never lost to a 400", async () => {
    findOwnerUserIdByWorkspaceId.mockRejectedValue(new Error("db down"))

    const response = await deliver("1001")

    expect(response.status).toBe(503)
    expect(acceptLeadgenAtIngress).not.toHaveBeenCalled()
  })

  test("a failed Page lookup while judging the route is a 503 as well", async () => {
    resolveBinding.mockRejectedValue(new Error("db down"))

    const response = await deliver("1001")

    expect(response.status).toBe(503)
    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("a batch with one failing lead answers 503; the lead stored before it is deduped on redelivery", async () => {
    acceptLeadgenAtIngress
      .mockResolvedValueOnce({ kind: "stored" })
      .mockRejectedValueOnce(new Error("db down"))

    const response = await deliver("1001", "1002")

    expect(response.status).toBe(503)
    expect(acceptLeadgenAtIngress).toHaveBeenCalledTimes(2)
  })

  test("a route of another app stores nothing and queues nothing", async () => {
    resolveBinding.mockResolvedValue({
      workspaceId: "workspace-1",
      integrationId: "integration-1",
      pageAppId: "another-app",
      workspaceOwnerId: "owner-1",
      tenantOwnerId: null,
    })

    const response = await deliver("1001")

    expect(response.status).toBe(200)
    expect(acceptLeadgenAtIngress).not.toHaveBeenCalled()
    expect(integrationQueueAdd).not.toHaveBeenCalled()
  })

  test("with the engine off the stamped job is queued for the first processor, as before", async () => {
    acceptLeadgenAtIngress.mockResolvedValue({ kind: "legacy" })

    const response = await deliver("1001")

    expect(response.status).toBe(200)
    expect(integrationQueueAdd).toHaveBeenCalledWith(
      "processLeadgen",
      expect.objectContaining({
        data: expect.objectContaining({
          leadgenId: "1001",
          receiptScope: expect.objectContaining({ workspaceId: "workspace-1" }),
        }),
      }),
      undefined,
    )
  })
})
