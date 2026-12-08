import { beforeEach, describe, expect, test, vi } from "vitest"
import type { CapiDeliveryMode } from "../src/meta-conversions/delivery"

const mocks = vi.hoisted(() => ({
  finishSending: vi.fn(),
  releaseClaim: vi.fn(),
  markSendStarted: vi.fn(),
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
    releaseClaim: mocks.releaseClaim,
    markSendStarted: mocks.markSendStarted,
    ensureDatasetId: mocks.ensureDatasetId,
  },
  resolveCapiAccessTokenForChannel: mocks.resolveCapiAccessToken,
}))
vi.mock("../src/conversions/terminal-transition", () => ({
  metaCapiTerminalTransition: mocks.finishSending,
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
const { QUEUED_SEND_DEADLINE_MS, STALE_CLAIM_AFTER_MS } = await import(
  "../src/meta-conversions/timing"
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
  // The fixtures' `occurredAt` is a fixed day: the age window is read against it.
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-11-29T12:00:00.000Z"))
  mocks.markSendStarted.mockResolvedValue(true)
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
      // The dataset the request went to is snapshotted on the row.
      datasetId: "ds-1",
      carriedTestCode: false,
    })
    expect(mocks.releaseClaim).not.toHaveBeenCalled()
  })

  test("a send that carried the Page-wide test code is marked, so it never counts as a conversion", async () => {
    mocks.findMessenger.mockResolvedValue({
      ...integration,
      capiTestEventCode: "TEST123",
    })

    await run("immediate")

    expect(mocks.sendConversionEvent).toHaveBeenCalledWith(
      expect.objectContaining({ testEventCode: "TEST123" }),
    )
    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({ to: "sent", carriedTestCode: true }),
    )
  })

  test("a provider failure of a test-code send is marked too; a failure before the send is not", async () => {
    mocks.findMessenger.mockResolvedValue({
      ...integration,
      capiTestEventCode: "TEST123",
    })
    mocks.sendConversionEvent.mockRejectedValue(metaError(400))

    await run("immediate")

    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({ to: "failed", carriedTestCode: true }),
    )

    vi.clearAllMocks()
    mocks.findMessenger.mockResolvedValue(null)
    mocks.finishSending.mockResolvedValue({ id: "evt-1" })
    await run("immediate")
    expect(mocks.finishSending.mock.calls[0]?.[0]).toMatchObject({
      to: "failed",
    })
    expect(
      mocks.finishSending.mock.calls[0]?.[0].carriedTestCode,
    ).toBeUndefined()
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

  test("the queued policy bounds the whole call well under the stale-lease window", async () => {
    await run("queued")

    const timeoutMs = mocks.sendConversionEvent.mock.calls[0]?.[0]?.timeoutMs
    expect(timeoutMs).toBe(QUEUED_SEND_DEADLINE_MS)
    expect(timeoutMs).toBeLessThan(STALE_CLAIM_AFTER_MS)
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

  test("a dependency read failure hands the event back to pending, never failed", async () => {
    mocks.findWorkspace.mockRejectedValue(new Error("db down"))

    await expect(run("immediate")).resolves.toBeUndefined()

    expect(mocks.releaseClaim).toHaveBeenCalledWith(lease)
    expect(mocks.finishSending).not.toHaveBeenCalled()
  })

  test("a lost lease writes no Error Log", async () => {
    mocks.sendConversionEvent.mockRejectedValue(metaError(400))
    mocks.finishSending.mockResolvedValue(null)

    await run("immediate")

    expect(mocks.logProviderError).not.toHaveBeenCalled()
  })

  test("a database error recording the sent status is tried again, then propagates", async () => {
    mocks.finishSending.mockRejectedValue(new Error("db down"))

    await expect(run("immediate")).rejects.toThrow("db down")
    expect(mocks.finishSending).toHaveBeenCalledTimes(3)
    expect(mocks.sendConversionEvent).toHaveBeenCalledTimes(1)
  })

  test("a transient error recording the sent status is absorbed by the retries: the event ends sent, the provider is called once", async () => {
    mocks.finishSending
      .mockRejectedValueOnce(new Error("blip"))
      .mockResolvedValue({ id: "evt-1" })

    await run("immediate")

    expect(mocks.finishSending).toHaveBeenCalledTimes(2)
    expect(mocks.finishSending).toHaveBeenLastCalledWith(
      expect.objectContaining({ to: "sent" }),
    )
    expect(mocks.sendConversionEvent).toHaveBeenCalledTimes(1)
  })

  test("a failure while connecting is not an unknown outcome: the queued policy retries it, a manual send fails it", async () => {
    const refused = () =>
      new MetaConversionsException(
        { httpStatusCode: 400, message: "connect" },
        false,
        new TypeError("fetch failed", {
          cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }),
        }),
      )
    mocks.sendConversionEvent.mockRejectedValue(refused())

    await expect(run("queued")).rejects.toBeInstanceOf(MetaConversionsException)
    expect(mocks.releaseClaim).toHaveBeenCalledWith(lease)

    mocks.releaseClaim.mockClear()
    mocks.finishSending.mockClear()
    await run("immediate")
    expect(mocks.releaseClaim).not.toHaveBeenCalled()
    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({ to: "failed", capiError: "connect" }),
    )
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
  // The origin of a request that got an HTTP answer; a bare Error is a transport failure.
  const answered = (status: number) =>
    Object.assign(new Error("answered"), { response: { status } })

  test("a send that got no answer is outcomeUnknown on the queued policy too, never retried", async () => {
    mocks.sendConversionEvent.mockRejectedValue(
      new MetaConversionsException(
        { httpStatusCode: 408, message: "timed out" },
        true,
        new Error("Request timed out"),
      ),
    )

    await run("queued")

    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "failed",
        capiError: "capi:outcomeUnknown",
      }),
    )
    expect(mocks.releaseClaim).not.toHaveBeenCalled()
  })

  test("an unreadable 2xx answer is outcomeUnknown as well", async () => {
    mocks.sendConversionEvent.mockRejectedValue(
      new MetaConversionsException(
        { httpStatusCode: 500, message: "bad body" },
        true,
        new SyntaxError("Unexpected end of JSON input"),
      ),
    )

    await run("queued")

    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({ capiError: "capi:outcomeUnknown" }),
    )
    expect(mocks.releaseClaim).not.toHaveBeenCalled()
  })

  test("a retryable error Meta answered still gives the lease back for the job's retry", async () => {
    mocks.sendConversionEvent.mockRejectedValue(
      new MetaConversionsException(
        { httpStatusCode: 503, message: "busy" },
        true,
        answered(503),
      ),
    )

    await expect(run("queued")).rejects.toBeInstanceOf(MetaConversionsException)

    expect(mocks.releaseClaim).toHaveBeenCalledWith(lease)
    expect(mocks.finishSending).not.toHaveBeenCalled()
  })

  test("the last attempt of a retryable answered error ends failed", async () => {
    mocks.sendConversionEvent.mockRejectedValue(
      new MetaConversionsException(
        { httpStatusCode: 503, message: "busy" },
        true,
        answered(503),
      ),
    )

    await run("queued", { finalAttempt: true })

    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({ to: "failed", capiError: "busy" }),
    )
  })

  test("a transport failure before the request started is still retried: Meta cannot have the event", async () => {
    mocks.ensureDatasetId.mockRejectedValue(
      new MetaConversionsException(
        { httpStatusCode: 408, message: "timed out" },
        true,
        new Error("Request timed out"),
      ),
    )
    mocks.resolveCapiAccessToken.mockResolvedValue({
      accessToken: "t",
      source: "oauth",
    })
    mocks.findMessenger.mockResolvedValue({ ...integration, datasetId: null })

    await expect(run("queued")).rejects.toBeInstanceOf(MetaConversionsException)

    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.releaseClaim).toHaveBeenCalledWith(lease)
  })

  test.each([
    ["queued", true],
    ["immediate", false],
  ] as const)("an error of our own code before the request hands the lease back, never failed or logged as a Meta error (%s)", async (mode, finalAttempt) => {
    mocks.ensureDatasetId.mockRejectedValue(new Error("pool timeout"))
    mocks.resolveCapiAccessToken.mockResolvedValue({
      accessToken: "t",
      source: "oauth",
    })
    mocks.findMessenger.mockResolvedValue({ ...integration, datasetId: null })

    await run(mode, { finalAttempt })

    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.releaseClaim).toHaveBeenCalledWith(lease)
    expect(mocks.finishSending).not.toHaveBeenCalled()
    expect(mocks.logProviderError).not.toHaveBeenCalled()
  })

  test("the request start is stamped under the lease right before the request", async () => {
    const order: string[] = []
    mocks.markSendStarted.mockImplementation(() => {
      order.push("stamp")
      return Promise.resolve(true)
    })
    mocks.sendConversionEvent.mockImplementation(() => {
      order.push("send")
      return Promise.resolve()
    })

    await run("queued")

    expect(order).toEqual(["stamp", "send"])
    expect(mocks.markSendStarted).toHaveBeenCalledWith(lease)
  })

  test("a lease lost before the request started sends nothing and writes nothing", async () => {
    mocks.markSendStarted.mockResolvedValue(false)

    await run("queued")

    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.finishSending).not.toHaveBeenCalled()
    expect(mocks.releaseClaim).not.toHaveBeenCalled()
  })
})

const DAY = 24 * 60 * 60 * 1000

describe("deliverClaimedMetaCapiEvent: offline (in-store) events", () => {
  const offlineEvent = {
    ...manualEvent,
    contactInboxId: null,
    actionSource: "physical_store" as const,
    source: "offline" as const,
    sourceKey: "offline:im-1:sale-1",
    userData: { em: ["e".repeat(64)], ph: ["f".repeat(64)] } as never,
    occurredAt: new Date(Date.now() - 30 * DAY),
  }

  test("is sent with its stored hashed identity and no contact lookups at all", async () => {
    await run("queued", { event: offlineEvent as never })

    expect(mocks.findContactInbox).not.toHaveBeenCalled()
    expect(mocks.findContact).not.toHaveBeenCalled()
    expect(mocks.sendConversionEvent).toHaveBeenCalledTimes(1)
    const [input] = mocks.sendConversionEvent.mock.calls[0]
    expect(input.event).toMatchObject({
      eventName: "Purchase",
      actionSource: "physical_store",
      eventId: "offline:im-1:sale-1",
      userData: { em: ["e".repeat(64)], ph: ["f".repeat(64)] },
    })
    expect(input.event).not.toHaveProperty("pageScopedUserId")
    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({ to: "sent", datasetId: "ds-1" }),
    )
  })

  test("a disconnect after the lease was taken still ends it skipped_disconnected, never sent", async () => {
    mocks.findMessenger.mockResolvedValue({
      ...integration,
      capiDisconnectedAt: new Date(),
    })

    await run("queued", { event: offlineEvent as never })

    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({ to: "skipped_disconnected" }),
    )
  })

  test("the in-store window is 62 days: a 63 day old event is ended before any Meta call", async () => {
    await run("queued", {
      event: {
        ...offlineEvent,
        occurredAt: new Date(Date.now() - 63 * DAY),
      } as never,
    })

    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.resolveCapiAccessToken).not.toHaveBeenCalled()
    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({ to: "failed", capiError: "capi:expired" }),
    )
  })
})

describe("deliverClaimedMetaCapiEvent: order lines", () => {
  const contents = [
    { id: "p1", quantity: 2, itemPrice: 10.5 },
    { id: "Gift card", quantity: 1, itemPrice: 50 },
  ]

  test("the stored lines go to Meta as the event's contents (id, quantity, price)", async () => {
    await run("queued", { event: { ...manualEvent, contents } as never })

    expect(mocks.sendConversionEvent.mock.calls[0]?.[0].event.contents).toEqual(
      contents,
    )
  })

  test("an event without lines sends no contents key", async () => {
    await run("queued", { event: { ...manualEvent, contents: null } as never })

    expect(
      mocks.sendConversionEvent.mock.calls[0]?.[0].event,
    ).not.toHaveProperty("contents")
  })
})

describe("deliverClaimedMetaCapiEvent: the chat event age window stays 7 days", () => {
  test("an 8 day old chat event is ended as expired without a request", async () => {
    await run("queued", {
      event: { ...manualEvent, occurredAt: new Date(Date.now() - 8 * DAY) },
    })

    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({ to: "failed", capiError: "capi:expired" }),
    )
  })

  test("a 6 day old chat event is sent", async () => {
    await run("queued", {
      event: { ...manualEvent, occurredAt: new Date(Date.now() - 6 * DAY) },
    })

    expect(mocks.sendConversionEvent).toHaveBeenCalledTimes(1)
  })
})
