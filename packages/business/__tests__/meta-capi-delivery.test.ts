import { beforeEach, describe, expect, test, vi } from "vitest"
import type { CapiDeliveryMode } from "../src/meta-conversions/delivery"

const mocks = vi.hoisted(() => ({
  finishSending: vi.fn(),
  releaseClaim: vi.fn(),
  ensureDatasetId: vi.fn(),
  resolveCapiAccessToken: vi.fn(),
  findMessenger: vi.fn(),
  findWhatsapp: vi.fn(),
  findContactInbox: vi.fn(),
  findContact: vi.fn(),
  findWorkspace: vi.fn(),
  logProviderError: vi.fn(),
  sendConversionEvent: vi.fn(),
  refreshScopeCache: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("../src/meta-conversions/service", () => ({
  metaConversionsService: {
    finishSending: mocks.finishSending,
    releaseClaim: mocks.releaseClaim,
    ensureDatasetId: mocks.ensureDatasetId,
  },
  resolveCapiAccessTokenForChannel: mocks.resolveCapiAccessToken,
}))
vi.mock("../src/integration-messenger/service", () => ({
  messengerIntegrationService: { findByIdForWorkspace: mocks.findMessenger },
}))
vi.mock("../src/integration-instagram/service", () => ({
  instagramIntegrationService: { findByIdForWorkspace: vi.fn() },
}))
vi.mock("../src/integration-whatsapp/service", () => ({
  integrationWhatsappService: { findByIdForWorkspace: mocks.findWhatsapp },
}))
vi.mock("../src/contact-inbox/service", () => ({
  contactInboxService: { findByUncached: mocks.findContactInbox },
}))
vi.mock("../src/contact/service", () => ({
  contactService: { findById: mocks.findContact },
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { findById: mocks.findWorkspace },
}))
vi.mock("../src/error-log", () => ({
  logProviderError: mocks.logProviderError,
}))
vi.mock("../src/logger", () => ({
  logger: { warn: mocks.warn, info: vi.fn(), error: vi.fn() },
}))
vi.mock("@chatbotx.io/integration-meta-conversions", async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  sendConversionEvent: mocks.sendConversionEvent,
  ensureDataset: vi.fn(),
}))

const { deliverClaimedMetaCapiEvent, MANUAL_SEND_TIMEOUT_MS } = await import(
  "../src/meta-conversions/delivery"
)
const { MetaConversionsException } = await import(
  "@chatbotx.io/integration-meta-conversions"
)

const lease = { id: "evt-1", workspaceId: "ws-1", claimToken: "tok-1" }

const manualEvent = {
  id: "evt-1",
  workspaceId: "ws-1",
  channel: "messenger" as const,
  integrationId: "im-1",
  contactInboxId: "ci-1",
  eventName: "Purchase" as const,
  actionSource: "business_messaging" as const,
  occurredAt: new Date("2026-11-29T10:00:00.000Z"),
  source: "manual" as const,
  sourceKey: "manual:abc",
  value: "100",
  currency: "USD",
  userData: null,
  capiStatus: "sending" as const,
}

const integration = {
  id: "im-1",
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  pageId: "page-1",
  hasCapiScope: true,
  capiScopeCheckedAt: null,
  datasetId: "ds-1",
  capiTestEventCode: null,
  capiDisconnectedAt: null,
}

const metaError = (status: number) =>
  new MetaConversionsException({ httpStatusCode: status, message: "boom" })

const run = (
  mode: CapiDeliveryMode,
  extra: { finalAttempt?: boolean; event?: typeof manualEvent } = {},
) =>
  deliverClaimedMetaCapiEvent({
    event: (extra.event ?? manualEvent) as never,
    lease,
    mode,
    finalAttempt: extra.finalAttempt,
    refreshScopeCache: mocks.refreshScopeCache,
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findMessenger.mockResolvedValue(integration)
  mocks.findContactInbox.mockResolvedValue({
    id: "ci-1",
    inboxId: "inbox-1",
    sourceId: "psid-1",
    contactId: "contact-1",
  })
  mocks.findContact.mockResolvedValue({ id: "contact-1", workspaceId: "ws-1" })
  mocks.findWorkspace.mockResolvedValue({
    id: "ws-1",
    capiLimitedDataUse: false,
  })
  mocks.resolveCapiAccessToken.mockResolvedValue({
    accessToken: "token-1",
    source: "oauth",
  })
  mocks.refreshScopeCache.mockImplementation(async (_c, i) => i)
  mocks.ensureDatasetId.mockResolvedValue("ds-1")
  mocks.sendConversionEvent.mockResolvedValue(undefined)
  mocks.finishSending.mockResolvedValue({ id: "evt-1" })
  mocks.releaseClaim.mockResolvedValue({ id: "evt-1" })
})

describe("deliverClaimedMetaCapiEvent immediate (manual) policy", () => {
  test("a successful send ends the event sent, with a bounded timeout and the merged user data", async () => {
    await run("immediate", {
      event: { ...manualEvent, userData: { em: ["a".repeat(64)] } as never },
    })

    expect(mocks.sendConversionEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        datasetId: "ds-1",
        timeoutMs: MANUAL_SEND_TIMEOUT_MS,
        event: expect.objectContaining({
          eventName: "Purchase",
          value: "100",
          userData: expect.objectContaining({
            em: ["a".repeat(64)],
            external_id: expect.any(Array),
          }),
        }),
      }),
    )
    expect(mocks.finishSending).toHaveBeenCalledWith({
      ...lease,
      to: "sent",
      capiSentAt: expect.any(Date),
    })
    expect(mocks.releaseClaim).not.toHaveBeenCalled()
  })

  test("sends the stored orderId, and no orderId when none was stored", async () => {
    await run("immediate", {
      event: { ...manualEvent, orderId: "ORD-1" } as never,
    })
    await run("immediate", {
      event: { ...manualEvent, orderId: null } as never,
    })

    const [withId, without] = mocks.sendConversionEvent.mock.calls.map(
      (call) => call[0].event,
    )
    expect(withId).toMatchObject({ orderId: "ORD-1" })
    expect(without).not.toHaveProperty("orderId")
  })

  test("the queued policy sets no send timeout (client default applies)", async () => {
    await run("queued")

    expect(mocks.sendConversionEvent.mock.calls[0]?.[0]).not.toHaveProperty(
      "timeoutMs",
    )
  })

  test("a Meta 4xx ends failed with one Error Log row", async () => {
    mocks.sendConversionEvent.mockRejectedValue(metaError(400))

    await run("immediate")

    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({ to: "failed", capiError: "boom" }),
    )
    expect(mocks.logProviderError).toHaveBeenCalledTimes(1)
    expect(mocks.releaseClaim).not.toHaveBeenCalled()
  })

  test.each([
    503, 429,
  ])("a retryable Meta %s fails at once: no release, no rethrow", async (status) => {
    mocks.sendConversionEvent.mockRejectedValue(metaError(status))

    await expect(run("immediate")).resolves.toBeUndefined()

    expect(mocks.releaseClaim).not.toHaveBeenCalled()
    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({ to: "failed", capiError: "boom" }),
    )
    expect(mocks.logProviderError).toHaveBeenCalledTimes(1)
  })

  test("a send that got no answer (timeout) ends failed as outcomeUnknown", async () => {
    mocks.sendConversionEvent.mockRejectedValue(
      new MetaConversionsException(
        { httpStatusCode: 400, message: "timed out" },
        false,
        new Error("Request timed out"),
      ),
    )

    await run("immediate")

    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "failed",
        capiError: "capi:outcomeUnknown",
      }),
    )
    expect(mocks.releaseClaim).not.toHaveBeenCalled()
  })

  test("an error before the send starts is a plain failure, never outcomeUnknown", async () => {
    mocks.ensureDatasetId.mockRejectedValue(
      new MetaConversionsException(
        { httpStatusCode: 400, message: "dataset timed out" },
        false,
        new Error("Request timed out"),
      ),
    )
    mocks.findMessenger.mockResolvedValue({ ...integration, datasetId: null })

    await run("immediate")

    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "failed",
        capiError: "dataset timed out",
      }),
    )
  })

  test("a dependency read failure fails the event without a retry", async () => {
    mocks.findWorkspace.mockRejectedValue(new Error("db down"))

    await expect(run("immediate")).resolves.toBeUndefined()

    expect(mocks.releaseClaim).not.toHaveBeenCalled()
    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({ to: "failed" }),
    )
  })

  test("a lost lease writes no Error Log", async () => {
    mocks.sendConversionEvent.mockRejectedValue(metaError(400))
    mocks.finishSending.mockResolvedValue(null)

    await run("immediate")

    expect(mocks.logProviderError).not.toHaveBeenCalled()
  })

  test("a database error recording the sent status propagates", async () => {
    mocks.finishSending.mockRejectedValue(new Error("db down"))

    await expect(run("immediate")).rejects.toThrow("db down")
    expect(mocks.finishSending).toHaveBeenCalledTimes(1)
  })

  test.each([
    [
      "a disconnected integration",
      { capiDisconnectedAt: new Date() },
      "skipped_disconnected",
    ],
    ["a missing CAPI scope", { hasCapiScope: false }, "skipped_no_scope"],
  ])("%s ends %s without sending", async (_label, patch, status) => {
    mocks.findMessenger.mockResolvedValue({ ...integration, ...patch })

    await run("immediate")

    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.finishSending).toHaveBeenCalledWith({ ...lease, to: status })
  })

  test("a WhatsApp event without a click id ends skipped_no_identity", async () => {
    mocks.findWhatsapp.mockResolvedValue({
      ...integration,
      id: "wa-1",
      wabaId: "waba-1",
    })
    mocks.findContactInbox.mockResolvedValue({
      id: "ci-1",
      inboxId: "inbox-1",
      sourceId: "wa-user",
      contactId: "contact-1",
      referral: null,
    })

    await run("immediate", {
      event: {
        ...manualEvent,
        channel: "whatsapp" as never,
        integrationId: "wa-1",
      },
    })

    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.finishSending).toHaveBeenCalledWith({
      ...lease,
      to: "skipped_no_identity",
    })
  })

  test("a missing integration ends failed without an Error Log", async () => {
    mocks.findMessenger.mockResolvedValue(null)

    await run("immediate")

    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "failed",
        capiError: "integrationNotFound",
      }),
    )
    expect(mocks.logProviderError).not.toHaveBeenCalled()
  })

  test("does not refresh the scope cache for a manual token source", async () => {
    mocks.resolveCapiAccessToken.mockResolvedValue({
      accessToken: "t",
      source: "manual",
    })

    await run("immediate")

    expect(mocks.refreshScopeCache).not.toHaveBeenCalled()
  })
})

describe("deliverClaimedMetaCapiEvent queued policy (same core)", () => {
  test("a timeout is a plain failure on the queued policy (behaviour unchanged)", async () => {
    mocks.sendConversionEvent.mockRejectedValue(
      new MetaConversionsException(
        { httpStatusCode: 400, message: "timed out" },
        false,
        new Error("Request timed out"),
      ),
    )

    await run("queued")

    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({ capiError: "timed out" }),
    )
  })
})
