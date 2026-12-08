import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findIntegration: vi.fn(),
  syncRoutingRoles: vi.fn(),
  getRoutingRoles: vi.fn(),
  enqueueMetaRoutingRefresh: vi.fn(),
  handleRecoverySignal: vi.fn(),
  findByUncached: vi.fn(),
  clearInferredOwnerLabels: vi.fn(),
  loggerInfo: vi.fn(),
  loggerWarn: vi.fn(),
}))
const gateway = vi.hoisted(() => ({ name: "worker-gateway" }))

vi.mock("@chatbotx.io/business", () => ({
  integrationWhatsappService: {
    findByInboxIdForWorkspaceOrNull: mocks.findIntegration,
    syncRoutingRoles: mocks.syncRoutingRoles,
  },
  handleRecoverySignal: mocks.handleRecoverySignal,
  contactInboxService: { findByUncached: mocks.findByUncached },
  clearInferredOwnerLabels: mocks.clearInferredOwnerLabels,
}))
vi.mock("@chatbotx.io/integration-whatsapp/api/routing-roles", () => ({
  getRoutingRoles: mocks.getRoutingRoles,
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueMetaRoutingRefresh: mocks.enqueueMetaRoutingRefresh,
}))
vi.mock("../src/lib/meta-business-agent-gateway", () => ({
  metaBusinessAgentGateway: gateway,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { info: mocks.loggerInfo, warn: mocks.loggerWarn },
}))

const {
  metaBusinessAgentWorkerRequest,
  refreshWhatsappRoutingRoles,
  routingRefreshPorts,
} = await import("../src/meta-business-agent/routing")
const { recoverFromSignal } = await import(
  "../src/meta-business-agent/recovery"
)
const { clearMetaInferredOwnerLabels, refreshMetaRoutingRoles } = await import(
  "../src/default/handlers/meta-business-agent-routing"
)

const REF = { workspaceId: "ws-1", inboxId: "inbox-1" }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.findIntegration.mockResolvedValue({ id: "iw-1" })
  mocks.syncRoutingRoles.mockResolvedValue({})
  mocks.enqueueMetaRoutingRefresh.mockResolvedValue(undefined)
})

describe("the worker request", () => {
  test("carries the workspace, the inbox and the worker's gateway, and nothing else", () => {
    expect(
      metaBusinessAgentWorkerRequest({ ...REF, extra: "ignored" } as never),
    ).toEqual({ ...REF, gateway })
  })
})

describe("the routing refresh", () => {
  test("syncs the stored roles of the inbox's WhatsApp number, fetching through getRoutingRoles", async () => {
    await refreshWhatsappRoutingRoles(REF)

    expect(mocks.findIntegration).toHaveBeenCalledWith(REF)
    const call = mocks.syncRoutingRoles.mock.calls[0][0]
    expect(call).toMatchObject({ id: "iw-1", workspaceId: "ws-1" })

    mocks.getRoutingRoles.mockResolvedValue({ enabled: true })
    await call.fetchRoutingRoles({
      accessToken: "token",
      version: "v23.0",
      phoneNumberId: "phone-1",
    })
    expect(mocks.getRoutingRoles).toHaveBeenCalledExactlyOnceWith({
      auth: { tokens: { accessToken: "token" }, version: "v23.0" },
      phoneNumberId: "phone-1",
    })
  })

  test("an inbox with no connected number refreshes nothing", async () => {
    mocks.findIntegration.mockResolvedValue(null)

    await refreshWhatsappRoutingRoles(REF)

    expect(mocks.syncRoutingRoles).not.toHaveBeenCalled()
  })

  test("a Meta failure rethrows (the sync has stored lastSyncFailedAt), so the gate fails closed and the job retries", async () => {
    mocks.syncRoutingRoles.mockRejectedValue(new Error("meta down"))

    await expect(refreshWhatsappRoutingRoles(REF)).rejects.toThrow("meta down")
  })

  test("the inline port is the same refresh, and the queued port is the deduped default-queue job", async () => {
    await routingRefreshPorts.refreshRoutingRoles(REF)
    await routingRefreshPorts.queueRoutingRefresh(REF)

    expect(mocks.syncRoutingRoles).toHaveBeenCalledTimes(1)
    expect(mocks.enqueueMetaRoutingRefresh).toHaveBeenCalledExactlyOnceWith(REF)
  })

  test("the job handler runs the same refresh", async () => {
    await refreshMetaRoutingRoles(REF)

    expect(mocks.syncRoutingRoles).toHaveBeenCalledTimes(1)
  })
})

describe("the inferred-label clear job", () => {
  test("clears the inbox's guessed labels through business", async () => {
    mocks.clearInferredOwnerLabels.mockResolvedValue(12)

    await clearMetaInferredOwnerLabels(REF)

    expect(mocks.clearInferredOwnerLabels).toHaveBeenCalledExactlyOnceWith(REF)
    expect(mocks.loggerInfo).toHaveBeenCalledWith(
      { inboxId: "inbox-1", cleared: 12 },
      expect.any(String),
    )
  })

  test("a run that cleared nothing logs nothing", async () => {
    mocks.clearInferredOwnerLabels.mockResolvedValue(0)

    await clearMetaInferredOwnerLabels(REF)

    expect(mocks.loggerInfo).not.toHaveBeenCalled()
  })

  test("a failure rethrows so BullMQ retries it", async () => {
    mocks.clearInferredOwnerLabels.mockRejectedValue(new Error("db down"))

    await expect(clearMetaInferredOwnerLabels(REF)).rejects.toThrow("db down")
  })
})

describe("recoverFromSignal", () => {
  const ref = {
    ...REF,
    contactInboxId: "ci-1",
    conversationId: "conv-1",
  }

  beforeEach(() => {
    mocks.handleRecoverySignal.mockResolvedValue(undefined)
  })

  test("uses the row the caller holds, with the refresh port", async () => {
    const contactInbox = { id: "ci-1" }

    await expect(
      recoverFromSignal("serviceSendRejectedNotOwner", {
        ...ref,
        contactInbox,
      } as never),
    ).resolves.toBeUndefined()

    expect(mocks.findByUncached).not.toHaveBeenCalled()
    expect(mocks.handleRecoverySignal).toHaveBeenCalledExactlyOnceWith(
      "serviceSendRejectedNotOwner",
      {
        workspaceId: "ws-1",
        inboxId: "inbox-1",
        contactInbox,
        conversationId: "conv-1",
        ports: { queueRoutingRefresh: routingRefreshPorts.queueRoutingRefresh },
      },
    )
  })

  test("reads the thread bound to its inbox when the caller holds no row", async () => {
    mocks.findByUncached.mockResolvedValue({ id: "ci-1" })

    await recoverFromSignal("takeRefusedNoRole", ref)

    expect(mocks.findByUncached).toHaveBeenCalledExactlyOnceWith({
      where: { id: "ci-1", inboxId: "inbox-1" },
    })
    expect(mocks.handleRecoverySignal).toHaveBeenCalledTimes(1)
  })

  test("a thread that is gone is dropped with a warning: nothing to recover", async () => {
    mocks.findByUncached.mockResolvedValue(undefined)

    await expect(
      recoverFromSignal("takeRefusedNoRole", ref),
    ).resolves.toBeUndefined()

    expect(mocks.handleRecoverySignal).not.toHaveBeenCalled()
    expect(mocks.loggerWarn).toHaveBeenCalled()
  })

  test("a failure of the handler propagates to the caller", async () => {
    mocks.findByUncached.mockResolvedValue({ id: "ci-1" })
    mocks.handleRecoverySignal.mockRejectedValue(new Error("db down"))

    await expect(recoverFromSignal("controlPassedToUs", ref)).rejects.toThrow(
      "db down",
    )
  })
})
