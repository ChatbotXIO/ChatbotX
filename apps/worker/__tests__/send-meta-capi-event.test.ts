import type { Job } from "bullmq"
import { beforeEach, describe, expect, test, vi } from "vitest"

type DatasetProvisionInput = {
  accessToken: string
  resourceId: string
  resourceName: string
}

type MessengerIntegration = typeof integration

const mocks = vi.hoisted(() => ({
  claimForSending: vi.fn(),
  finishSending: vi.fn(),
  releaseClaim: vi.fn(),
  markSendStarted: vi.fn(),
  findMessengerIntegration: vi.fn(),
  findInstagramIntegration: vi.fn(),
  findWhatsappIntegration: vi.fn(),
  refreshCapiScopeCache: vi.fn(),
  ensureDatasetId: vi.fn(),
  findContactInbox: vi.fn(),
  findContactByIdForWorkspace: vi.fn(),
  withBlockedOwnerGuard: vi.fn(
    async (_workspaceId: string | undefined, fn: () => Promise<void>) =>
      await fn(),
  ),
  ensureDataset: vi.fn(),
  sendConversionEvent: vi.fn(),
  resolveCapiAccessToken: vi.fn(),
  defaultQueueAdd: vi.fn(),
  findWorkspaceById: vi.fn(),
  logProviderError: vi.fn(),
}))

vi.mock("@chatbotx.io/business/error-log", () => ({
  logProviderError: (...args: unknown[]) => mocks.logProviderError(...args),
}))

// The delivery core lives in `packages/business` and imports its services by
// relative path, so they are mocked by module (the worker's own `@chatbotx.io/business`
// imports resolve to the same modules).
vi.mock(
  "../../../packages/business/src/contact/service",
  async (importActual) => ({
    ...(await importActual<Record<string, unknown>>()),
    contactService: { findById: mocks.findContactByIdForWorkspace },
  }),
)

vi.mock(
  "../../../packages/business/src/contact-inbox/service",
  async (importActual) => ({
    ...(await importActual<Record<string, unknown>>()),
    contactInboxService: { findByUncached: mocks.findContactInbox },
  }),
)

vi.mock(
  "../../../packages/business/src/integration-instagram/service",
  async (importActual) => ({
    ...(await importActual<Record<string, unknown>>()),
    instagramIntegrationService: {
      findByIdForWorkspace: mocks.findInstagramIntegration,
    },
  }),
)

vi.mock(
  "../../../packages/business/src/integration-messenger/service",
  async (importActual) => ({
    ...(await importActual<Record<string, unknown>>()),
    messengerIntegrationService: {
      findByIdForWorkspace: mocks.findMessengerIntegration,
    },
  }),
)

vi.mock(
  "../../../packages/business/src/integration-whatsapp/service",
  async (importActual) => ({
    ...(await importActual<Record<string, unknown>>()),
    integrationWhatsappService: {
      findByIdForWorkspace: mocks.findWhatsappIntegration,
    },
  }),
)

vi.mock(
  "../../../packages/business/src/workspace/service",
  async (importActual) => ({
    ...(await importActual<Record<string, unknown>>()),
    workspaceService: { findById: mocks.findWorkspaceById },
  }),
)

vi.mock(
  "../../../packages/business/src/conversions/terminal-transition",
  () => ({ metaCapiTerminalTransition: mocks.finishSending }),
)

vi.mock(
  "../../../packages/business/src/meta-conversions/service",
  async (importActual) => ({
    ...(await importActual<Record<string, unknown>>()),
    metaConversionsService: {
      claimForSending: mocks.claimForSending,
      releaseClaim: mocks.releaseClaim,
      markSendStarted: mocks.markSendStarted,
      refreshCapiScopeCache: mocks.refreshCapiScopeCache,
      ensureDatasetId: mocks.ensureDatasetId,
    },
    resolveCapiAccessTokenForChannel: mocks.resolveCapiAccessToken,
  }),
)

vi.mock(
  "../../../packages/business/src/workspace-lifecycle/with-blocked-owner-guard",
  async (importActual) => ({
    ...(await importActual<Record<string, unknown>>()),
    withBlockedOwnerGuard: mocks.withBlockedOwnerGuard,
  }),
)

vi.mock("@chatbotx.io/integration-meta-conversions", () => ({
  ensureDataset: mocks.ensureDataset,
  buildDatasetName: (name: string) =>
    name.trim() ? `${name.trim()} Event Data` : "Event Data",
  sendConversionEvent: mocks.sendConversionEvent,
  // Only a MetaConversionsException can be a request with no answer. An error named
  // "Local" is one of our own (a database read), not the provider client's.
  classifySendFailure: (error: unknown) =>
    error instanceof Error && error.name === "Local" ? "local" : "answered",
}))

vi.mock("@chatbotx.io/worker-config", async () => {
  const actual = await vi.importActual<
    typeof import("@chatbotx.io/worker-config")
  >("@chatbotx.io/worker-config")
  return {
    ...actual,
    defaultQueue: { add: mocks.defaultQueueAdd },
  }
})

vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const { handleSendMetaCapiEvent } = await import(
  "../src/integration/handlers/meta-conversions/send-meta-capi-event"
)

const jobData = {
  metaCapiEventId: "mce-1",
  workspaceId: "ws-1",
}

const makeJob = (attemptsMade = 0, attempts = 5) =>
  ({ attemptsMade, opts: { attempts } }) as unknown as Job
const job = makeJob()

const pendingEvent = {
  id: "mce-1",
  workspaceId: "ws-1",
  channel: "messenger" as const,
  integrationId: "im-1",
  contactInboxId: "ci-1",
  eventName: "LeadSubmitted" as const,
  actionSource: "business_messaging" as const,
  occurredAt: new Date("2026-08-10T10:00:00.000Z"),
  source: "flowStep" as const,
  sourceKey: "flow:step-1:ci-1:20260810",
  capiStatus: "pending" as const,
}

const integration = {
  id: "im-1",
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  pageId: "page-1",
  hasCapiScope: true,
  capiScopeCheckedAt: null,
  datasetId: null,
  auth: {
    tokens: { accessToken: "token-1" },
  },
}

const contactInbox = {
  id: "ci-1",
  inboxId: "inbox-1",
  sourceId: "psid-1",
  contactId: "contact-1",
}

const whatsappIntegration = {
  id: "wa-1",
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  wabaId: "waba-1",
  hasCapiScope: true,
  capiScopeCheckedAt: null,
  datasetId: null,
  auth: {
    tokens: { accessToken: "token-1" },
  },
}

const whatsappPendingEvent = {
  ...pendingEvent,
  channel: "whatsapp" as const,
  integrationId: "wa-1",
}

const whatsappContactInbox = {
  id: "ci-1",
  inboxId: "inbox-1",
  sourceId: "wa-user-1",
  referral: { ctwaClid: "clid-1" },
  contactId: "contact-1",
}

const localError = (message: string): Error =>
  Object.assign(new Error(message), { name: "Local" })

describe("handleSendMetaCapiEvent", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // The fixtures' `occurredAt` is a fixed day: the event age window (Meta
    // accepts 7 days) is read against it, so the clock stays next to it.
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-08-10T12:00:00.000Z"))
    mocks.claimForSending.mockResolvedValue(pendingEvent)
    mocks.findMessengerIntegration.mockResolvedValue(integration)
    mocks.findInstagramIntegration.mockResolvedValue(undefined)
    mocks.findWhatsappIntegration.mockResolvedValue(undefined)
    mocks.refreshCapiScopeCache.mockImplementation(
      async (input: { integration: MessengerIntegration }) => input.integration,
    )
    mocks.findContactInbox.mockResolvedValue(contactInbox)
    // Workspace-scoped: resolving a truthy row here is what asserts the
    // contact inbox's contact actually belongs to the event's workspace
    // (Phase 0 guard).
    mocks.findContactByIdForWorkspace.mockResolvedValue({
      id: "contact-1",
      workspaceId: "ws-1",
    })
    mocks.ensureDataset.mockResolvedValue("dataset-1")
    mocks.resolveCapiAccessToken.mockResolvedValue({
      accessToken: "token-1",
      source: "oauth",
    })
    mocks.ensureDatasetId.mockImplementation(
      async (input: {
        provisionDataset: (data: DatasetProvisionInput) => Promise<string>
      }) =>
        await input.provisionDataset({
          accessToken: "token-1",
          resourceId: "page-1",
          resourceName: "Acme Page",
        }),
    )
    mocks.sendConversionEvent.mockResolvedValue(undefined)
    mocks.finishSending.mockResolvedValue({ id: "mce-1" })
    mocks.releaseClaim.mockResolvedValue({ id: "mce-1" })
    mocks.markSendStarted.mockResolvedValue(true)
    mocks.findWorkspaceById.mockResolvedValue({
      id: "ws-1",
      capiLimitedDataUse: false,
    })
  })

  // Deterministic — matches `hashContactUserData({ id: "contact-1" })`'s
  // external_id (SHA-256 of the opaque contact id, unnormalized). Computed
  // independently with `shasum -a 256`, not hand-guessed.
  const CONTACT_1_EXTERNAL_ID_HASH =
    "35cbf2467d4fcab72620da43ded47984b0b3edfca1fa34c3fe43dd4917165d8a"
  const CONTACT_1_USER_DATA = { external_id: [CONTACT_1_EXTERNAL_ID_HASH] }

  test("sends a pending event and marks it sent", async () => {
    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.withBlockedOwnerGuard).toHaveBeenCalledWith(
      "ws-1",
      expect.any(Function),
    )
    expect(mocks.findMessengerIntegration).toHaveBeenCalledWith({
      id: "im-1",
      workspaceId: "ws-1",
    })
    expect(mocks.refreshCapiScopeCache).toHaveBeenCalledWith({
      channel: "messenger",
      integration,
      checkScope: expect.any(Function),
    })
    expect(mocks.ensureDataset).toHaveBeenCalledWith({
      resourceType: "page",
      resourceId: "page-1",
      accessToken: "token-1",
      datasetName: "Acme Page Event Data",
    })
    expect(mocks.sendConversionEvent).toHaveBeenCalledWith({
      timeoutMs: 60_000,
      datasetId: "dataset-1",
      accessToken: "token-1",
      event: {
        eventName: "LeadSubmitted",
        occurredAt: pendingEvent.occurredAt,
        eventId: "flow:step-1:ci-1:20260810",
        messagingChannel: "messenger",
        pageId: "page-1",
        pageScopedUserId: "psid-1",
        userData: CONTACT_1_USER_DATA,
      },
    })
    expect(mocks.finishSending).toHaveBeenCalledWith({
      id: "mce-1",
      workspaceId: "ws-1",
      claimToken: expect.any(String),
      carriedTestCode: false,
      to: "sent",
      capiSentAt: expect.any(Date),
      datasetId: expect.any(String),
    })
  })

  test("forwards the integration's saved test_event_code to the send", async () => {
    mocks.refreshCapiScopeCache.mockResolvedValue({
      ...integration,
      capiTestEventCode: "TEST33520",
    })

    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.sendConversionEvent).toHaveBeenCalledWith(
      expect.objectContaining({ testEventCode: "TEST33520" }),
    )
    // The send went to Test Events, so history must not count it as a conversion.
    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({ to: "sent", carriedTestCode: true }),
    )
  })

  test("a manualTest event re-reads the integration and sends with the current test code", async () => {
    mocks.claimForSending.mockResolvedValue({
      ...pendingEvent,
      source: "manualTest" as const,
    })
    mocks.findMessengerIntegration.mockResolvedValue({
      ...integration,
      capiTestEventCode: "TEST33520",
    })

    await handleSendMetaCapiEvent(jobData, job)

    // Once at job start, once again right before the send.
    expect(mocks.findMessengerIntegration).toHaveBeenCalledTimes(2)
    expect(mocks.sendConversionEvent).toHaveBeenCalledWith(
      expect.objectContaining({ testEventCode: "TEST33520" }),
    )
  })

  test("a manualTest event whose test code was cleared is marked failed and never sent", async () => {
    mocks.claimForSending.mockResolvedValue({
      ...pendingEvent,
      source: "manualTest" as const,
    })

    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "mce-1",
        to: "failed",
        capiError: "testEventCodeMissing",
      }),
    )
  })

  test("threads limitedDataUse: true from the workspace onto the conversion event payload", async () => {
    mocks.findWorkspaceById.mockResolvedValue({
      id: "ws-1",
      capiLimitedDataUse: true,
    })

    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.sendConversionEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({ limitedDataUse: true }),
      }),
    )
  })

  test("a workspace read failure releases the claim and rethrows instead of sending with the wrong LDU state", async () => {
    mocks.findWorkspaceById.mockRejectedValue(
      localError("workspace read failed"),
    )

    await expect(handleSendMetaCapiEvent(jobData, job)).rejects.toThrow(
      "workspace read failed",
    )

    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    // Not marked failed: this must retry via BullMQ, not terminally fail.
    expect(mocks.finishSending).not.toHaveBeenCalled()
    expect(mocks.releaseClaim).toHaveBeenCalledWith({
      id: "mce-1",
      workspaceId: "ws-1",
      claimToken: expect.any(String),
    })
  })

  test("a database error while stamping the send start releases the claim and sends nothing", async () => {
    mocks.markSendStarted.mockRejectedValue(localError("pool timeout"))

    await expect(handleSendMetaCapiEvent(jobData, job)).rejects.toThrow(
      "pool timeout",
    )

    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.releaseClaim).toHaveBeenCalledTimes(1)
    expect(mocks.finishSending).not.toHaveBeenCalled()
    expect(mocks.logProviderError).not.toHaveBeenCalled()
  })

  test("a workspace read failure on the final attempt hands the claim back without failing the event", async () => {
    mocks.findWorkspaceById.mockRejectedValue(
      localError("workspace read failed"),
    )

    await handleSendMetaCapiEvent(jobData, makeJob(4))

    expect(mocks.releaseClaim).toHaveBeenCalledTimes(1)
    expect(mocks.finishSending).not.toHaveBeenCalled()
    expect(mocks.logProviderError).not.toHaveBeenCalled()
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
  })

  test("sends a manual-token event with a stored dataset without refreshing scope", async () => {
    mocks.findMessengerIntegration.mockResolvedValue({
      ...integration,
      datasetId: "dataset-manual",
      capiAccessToken: { encrypted: true },
      hasCapiScope: false,
    })
    mocks.resolveCapiAccessToken.mockResolvedValue({
      accessToken: "manual-token-1",
      source: "manual",
    })

    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.refreshCapiScopeCache).not.toHaveBeenCalled()
    expect(mocks.ensureDatasetId).not.toHaveBeenCalled()
    expect(mocks.ensureDataset).not.toHaveBeenCalled()
    expect(mocks.sendConversionEvent).toHaveBeenCalledWith({
      timeoutMs: 60_000,
      datasetId: "dataset-manual",
      accessToken: "manual-token-1",
      event: {
        eventName: "LeadSubmitted",
        occurredAt: pendingEvent.occurredAt,
        eventId: "flow:step-1:ci-1:20260810",
        messagingChannel: "messenger",
        pageId: "page-1",
        pageScopedUserId: "psid-1",
        userData: CONTACT_1_USER_DATA,
      },
    })
    expect(mocks.finishSending).toHaveBeenCalledWith({
      id: "mce-1",
      workspaceId: "ws-1",
      claimToken: expect.any(String),
      carriedTestCode: false,
      to: "sent",
      capiSentAt: expect.any(Date),
      datasetId: expect.any(String),
    })
  })

  test("skips a manual-token event without a stored dataset", async () => {
    mocks.resolveCapiAccessToken.mockResolvedValue({
      accessToken: "manual-token-1",
      source: "manual",
    })

    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.finishSending).toHaveBeenCalledWith({
      id: "mce-1",
      workspaceId: "ws-1",
      claimToken: expect.any(String),
      to: "skipped_no_scope",
    })
    // A manual token skips the OAuth scope refresh entirely; the contact
    // identity is resolved up front (shared with the WhatsApp identity gate)
    // but no dataset is provisioned and nothing is sent.
    expect(mocks.refreshCapiScopeCache).not.toHaveBeenCalled()
    expect(mocks.ensureDatasetId).not.toHaveBeenCalled()
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
  })

  test("forwards value and currency to the conversion event payload", async () => {
    mocks.claimForSending.mockResolvedValue({
      ...pendingEvent,
      value: "10.5",
      currency: "USD",
    })

    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.sendConversionEvent).toHaveBeenCalledWith({
      timeoutMs: 60_000,
      datasetId: "dataset-1",
      accessToken: "token-1",
      event: {
        eventName: "LeadSubmitted",
        occurredAt: pendingEvent.occurredAt,
        eventId: "flow:step-1:ci-1:20260810",
        messagingChannel: "messenger",
        pageId: "page-1",
        pageScopedUserId: "psid-1",
        value: "10.5",
        currency: "USD",
        userData: CONTACT_1_USER_DATA,
      },
    })
  })

  test("forwards contentType and contentIds to the conversion event payload", async () => {
    mocks.claimForSending.mockResolvedValue({
      ...pendingEvent,
      contentType: "product" as const,
      contentIds: ["sku-1", "sku-2"],
    })

    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.sendConversionEvent).toHaveBeenCalledWith({
      timeoutMs: 60_000,
      datasetId: "dataset-1",
      accessToken: "token-1",
      event: {
        eventName: "LeadSubmitted",
        occurredAt: pendingEvent.occurredAt,
        eventId: "flow:step-1:ci-1:20260810",
        messagingChannel: "messenger",
        pageId: "page-1",
        pageScopedUserId: "psid-1",
        contentType: "product",
        contentIds: ["sku-1", "sku-2"],
        userData: CONTACT_1_USER_DATA,
      },
    })
  })

  test("a non-business_messaging action source identifies the person by hashed data only", async () => {
    mocks.claimForSending.mockResolvedValue({
      ...pendingEvent,
      eventName: "Lead",
      actionSource: "email" as const,
    })

    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.sendConversionEvent).toHaveBeenCalledWith({
      timeoutMs: 60_000,
      datasetId: "dataset-1",
      accessToken: "token-1",
      event: {
        eventName: "Lead",
        occurredAt: pendingEvent.occurredAt,
        eventId: "flow:step-1:ci-1:20260810",
        actionSource: "email",
        userData: CONTACT_1_USER_DATA,
      },
    })
    // A non-messaging event has no channel identity to send, so it must
    // always carry hashed customer info — `external_id` is the one field
    // `hashContactUserData` never omits.
    expect(mocks.sendConversionEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({
          userData: expect.objectContaining({
            external_id: [CONTACT_1_EXTERNAL_ID_HASH],
          }),
        }),
      }),
    )
  })

  test("merges the hashes stored on a manual event with the contact's own, without duplicates", async () => {
    const stored = "a".repeat(64)
    mocks.claimForSending.mockResolvedValue({
      ...pendingEvent,
      userData: { em: [stored], external_id: [CONTACT_1_EXTERNAL_ID_HASH] },
    })

    await handleSendMetaCapiEvent(jobData, job)

    const [{ event }] = mocks.sendConversionEvent.mock.calls[0] as [
      { event: { userData: unknown } },
    ]
    expect(event.userData).toEqual({
      em: [stored],
      external_id: [CONTACT_1_EXTERNAL_ID_HASH],
    })
  })

  test("skips when the integration lacks CAPI scope", async () => {
    mocks.refreshCapiScopeCache.mockResolvedValue({
      ...integration,
      hasCapiScope: false,
    })

    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.finishSending).toHaveBeenCalledWith({
      id: "mce-1",
      workspaceId: "ws-1",
      claimToken: expect.any(String),
      to: "skipped_no_scope",
    })
    expect(mocks.ensureDatasetId).not.toHaveBeenCalled()
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
  })

  test("rethrows scope-check refresh failures without marking skipped_no_scope", async () => {
    const refreshError = Object.assign(new Error("debug_token unavailable"), {
      retryable: true,
    })
    mocks.refreshCapiScopeCache.mockRejectedValue(refreshError)

    await expect(handleSendMetaCapiEvent(jobData, job)).rejects.toThrow(
      "debug_token unavailable",
    )

    expect(mocks.finishSending).not.toHaveBeenCalledWith(
      expect.objectContaining({
        id: "mce-1",
        workspaceId: "ws-1",
        to: "skipped_no_scope",
      }),
    )
    expect(mocks.finishSending).not.toHaveBeenCalled()
    expect(mocks.releaseClaim).toHaveBeenCalledTimes(1)
    expect(mocks.ensureDatasetId).not.toHaveBeenCalled()
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
  })

  test("marks terminal failures failed and logs them", async () => {
    mocks.sendConversionEvent.mockRejectedValue(new Error("invalid token"))

    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.finishSending).toHaveBeenCalledWith({
      id: "mce-1",
      workspaceId: "ws-1",
      claimToken: expect.any(String),
      carriedTestCode: false,
      to: "failed",
      capiError: "invalid token",
    })
    expect(mocks.logProviderError).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "meta-conversions",
        workspaceId: "ws-1",
        httpCode: "400",
        // Both identities, not just the channel-side one: `contactId` is the
        // field the builder's Error Log table renders, and it was already
        // validated workspace-scoped before the send.
        contactId: "contact-1",
        sourceId: "psid-1",
      }),
    )
  })

  test("throws retryable failures so BullMQ retries", async () => {
    const retryableError = Object.assign(new Error("rate limited"), {
      retryable: true,
    })
    mocks.sendConversionEvent.mockRejectedValue(retryableError)

    await expect(handleSendMetaCapiEvent(jobData, job)).rejects.toThrow(
      "rate limited",
    )

    expect(mocks.finishSending).not.toHaveBeenCalledWith(
      expect.objectContaining({ to: "failed" }),
    )
    expect(mocks.releaseClaim).toHaveBeenCalledTimes(1)
    expect(mocks.logProviderError).not.toHaveBeenCalled()
  })

  test("a retryable failure on the final attempt fails the event once, logs once and does not rethrow", async () => {
    mocks.sendConversionEvent.mockRejectedValue(
      Object.assign(new Error("rate limited"), { retryable: true }),
    )

    await handleSendMetaCapiEvent(jobData, makeJob(4))

    expect(mocks.releaseClaim).not.toHaveBeenCalled()
    expect(mocks.finishSending).toHaveBeenCalledTimes(1)
    expect(mocks.finishSending).toHaveBeenCalledWith(
      expect.objectContaining({ to: "failed", capiError: "rate limited" }),
    )
    expect(mocks.logProviderError).toHaveBeenCalledTimes(1)
  })

  test("no Error Log is written when the failure update lost the lease", async () => {
    mocks.sendConversionEvent.mockRejectedValue(new Error("invalid token"))
    mocks.finishSending.mockResolvedValue(null)

    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.logProviderError).not.toHaveBeenCalled()
  })

  test("a non-claimable event (sent, sending elsewhere or another generation) is a no-op", async () => {
    mocks.claimForSending.mockResolvedValue(null)

    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.findMessengerIntegration).not.toHaveBeenCalled()
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.finishSending).not.toHaveBeenCalled()
  })

  test("a job without attempt (queued before generations) claims generation 0", async () => {
    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.claimForSending).toHaveBeenCalledWith({
      id: "mce-1",
      workspaceId: "ws-1",
      claimToken: expect.any(String),
      attempt: 0,
    })
    expect(mocks.sendConversionEvent).toHaveBeenCalledTimes(1)
  })

  test("a stale job generation claims its own generation and sends nothing when it is gone", async () => {
    mocks.claimForSending.mockResolvedValue(null)

    await handleSendMetaCapiEvent({ ...jobData, attempt: 1 }, job)

    expect(mocks.claimForSending).toHaveBeenCalledWith(
      expect.objectContaining({ attempt: 1 }),
    )
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
  })

  test("two deliveries of the same job send once: only the claim winner sends", async () => {
    mocks.claimForSending
      .mockResolvedValueOnce(pendingEvent)
      .mockResolvedValueOnce(null)

    await Promise.all([
      handleSendMetaCapiEvent(jobData, job),
      handleSendMetaCapiEvent(jobData, job),
    ])

    expect(mocks.sendConversionEvent).toHaveBeenCalledTimes(1)
    expect(mocks.finishSending).toHaveBeenCalledTimes(1)
  })

  test("a blocked owner claims nothing and sends nothing", async () => {
    mocks.withBlockedOwnerGuard.mockResolvedValueOnce(undefined)

    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.claimForSending).not.toHaveBeenCalled()
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
  })

  describe.each([
    [
      "integration",
      () =>
        mocks.findMessengerIntegration.mockRejectedValue(
          localError("read failed"),
        ),
    ],
    [
      "contact inbox",
      () => mocks.findContactInbox.mockRejectedValue(localError("read failed")),
    ],
    [
      "contact",
      () =>
        mocks.findContactByIdForWorkspace.mockRejectedValue(
          localError("read failed"),
        ),
    ],
  ])("a %s read failure", (_name, breakRead) => {
    test("releases the claim and rethrows before the final attempt", async () => {
      breakRead()

      await expect(handleSendMetaCapiEvent(jobData, job)).rejects.toThrow(
        "read failed",
      )

      expect(mocks.releaseClaim).toHaveBeenCalledTimes(1)
      expect(mocks.finishSending).not.toHaveBeenCalled()
      expect(mocks.logProviderError).not.toHaveBeenCalled()
      expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    })

    test("hands the claim back without failing the event on the final attempt", async () => {
      breakRead()

      await handleSendMetaCapiEvent(jobData, makeJob(4))

      expect(mocks.releaseClaim).toHaveBeenCalledTimes(1)
      expect(mocks.finishSending).not.toHaveBeenCalled()
      expect(mocks.logProviderError).not.toHaveBeenCalled()
      expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    })
  })

  test("a database error recording the sent status propagates without failing an accepted event", async () => {
    mocks.finishSending.mockImplementation((input: { to: string }) =>
      input.to === "sent"
        ? Promise.reject(new Error("db down"))
        : Promise.resolve({ id: "mce-1" }),
    )

    await expect(handleSendMetaCapiEvent(jobData, job)).rejects.toThrow(
      "db down",
    )

    expect(mocks.sendConversionEvent).toHaveBeenCalledTimes(1)
    expect(mocks.finishSending).not.toHaveBeenCalledWith(
      expect.objectContaining({ to: "failed" }),
    )
    expect(mocks.releaseClaim).not.toHaveBeenCalled()
    expect(mocks.logProviderError).not.toHaveBeenCalled()
  })

  test("user-disconnected integration skips the event without sending", async () => {
    mocks.findMessengerIntegration.mockResolvedValue({
      ...integration,
      capiDisconnectedAt: new Date("2026-08-13T00:00:00Z"),
    })

    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.finishSending).toHaveBeenCalledWith({
      id: "mce-1",
      workspaceId: "ws-1",
      claimToken: expect.any(String),
      to: "skipped_disconnected",
    })
    expect(mocks.refreshCapiScopeCache).not.toHaveBeenCalled()
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
  })

  test("missing integration marks the event failed without sending", async () => {
    mocks.findMessengerIntegration.mockResolvedValue(undefined)

    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.finishSending).toHaveBeenCalledWith({
      id: "mce-1",
      workspaceId: "ws-1",
      claimToken: expect.any(String),
      to: "failed",
      capiError: "integrationNotFound",
    })
    expect(mocks.refreshCapiScopeCache).not.toHaveBeenCalled()
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.logProviderError).not.toHaveBeenCalled()
  })

  test("missing contact inbox marks the event failed without sending", async () => {
    mocks.findContactInbox.mockResolvedValue(null)

    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.finishSending).toHaveBeenCalledWith({
      id: "mce-1",
      workspaceId: "ws-1",
      claimToken: expect.any(String),
      to: "failed",
      capiError: "contactInboxNotFound",
    })
    expect(mocks.ensureDatasetId).not.toHaveBeenCalled()
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.logProviderError).not.toHaveBeenCalled()
  })

  test("marks failed when the contact inbox's contact belongs to a different workspace (Phase 0 guard)", async () => {
    // `contactInboxService.findByUncached` is looked up by id alone, with no
    // workspace scoping — simulate a foreign/stale contactInboxId by having
    // the workspace-scoped contact lookup come back empty.
    mocks.findContactByIdForWorkspace.mockResolvedValue(undefined)

    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.findContactByIdForWorkspace).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "contact-1",
    })
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.finishSending).toHaveBeenCalledWith({
      id: "mce-1",
      workspaceId: "ws-1",
      claimToken: expect.any(String),
      to: "failed",
      capiError: "contactInboxWorkspaceMismatch",
    })
  })

  test("marks failed when the contact inbox belongs to a different inbox than the resolved integration (Phase 0 guard)", async () => {
    mocks.findContactInbox.mockResolvedValue({
      ...contactInbox,
      inboxId: "inbox-other",
    })

    await handleSendMetaCapiEvent(jobData, job)

    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.finishSending).toHaveBeenCalledWith({
      id: "mce-1",
      workspaceId: "ws-1",
      claimToken: expect.any(String),
      to: "failed",
      capiError: "contactInboxWorkspaceMismatch",
    })
  })

  describe("whatsapp channel", () => {
    beforeEach(() => {
      mocks.claimForSending.mockResolvedValue(whatsappPendingEvent)
      mocks.findWhatsappIntegration.mockResolvedValue(whatsappIntegration)
      mocks.findContactInbox.mockResolvedValue(whatsappContactInbox)
      mocks.refreshCapiScopeCache.mockImplementation(
        async (input: { integration: typeof whatsappIntegration }) =>
          input.integration,
      )
      mocks.ensureDatasetId.mockImplementation(
        async (input: {
          provisionDataset: (data: DatasetProvisionInput) => Promise<string>
        }) =>
          // The adapter supplies the dataset-creation token (WhatsApp's agency
          // system-user token); the handler just forwards it.
          await input.provisionDataset({
            accessToken: "wa-system-token",
            resourceId: "waba-1",
            resourceName: "Acme WABA",
          }),
      )
    })

    test("sends a pending whatsapp event with a ctwa_clid and marks it sent", async () => {
      await handleSendMetaCapiEvent(jobData, job)

      expect(mocks.findWhatsappIntegration).toHaveBeenCalledWith({
        id: "wa-1",
        workspaceId: "ws-1",
      })
      // The handler forwards the adapter-resolved creation token unchanged.
      expect(mocks.ensureDataset).toHaveBeenCalledWith({
        resourceType: "waba",
        resourceId: "waba-1",
        accessToken: "wa-system-token",
        datasetName: "Acme WABA Event Data",
      })
      expect(mocks.sendConversionEvent).toHaveBeenCalledWith({
        timeoutMs: 60_000,
        datasetId: "dataset-1",
        accessToken: "token-1",
        event: {
          eventName: "LeadSubmitted",
          occurredAt: whatsappPendingEvent.occurredAt,
          eventId: "flow:step-1:ci-1:20260810",
          messagingChannel: "whatsapp",
          wabaId: "waba-1",
          ctwaClid: "clid-1",
          userData: CONTACT_1_USER_DATA,
        },
      })
      expect(mocks.finishSending).toHaveBeenCalledWith({
        id: "mce-1",
        workspaceId: "ws-1",
        claimToken: expect.any(String),
        carriedTestCode: false,
        to: "sent",
        capiSentAt: expect.any(Date),
        datasetId: expect.any(String),
      })
    })

    test("a whatsapp event with a non-messaging action source and no ctwa_clid is still sent", async () => {
      // The ctwa_clid gate only applies when the action source actually uses
      // the messaging identity (`business_messaging`) — an `email` action
      // source identifies the person via hashed customer info instead, so a
      // missing ctwa_clid must not skip it.
      mocks.claimForSending.mockResolvedValue({
        ...whatsappPendingEvent,
        eventName: "Lead",
        actionSource: "email" as const,
      })
      mocks.findContactInbox.mockResolvedValue({
        ...whatsappContactInbox,
        referral: null,
      })

      await handleSendMetaCapiEvent(jobData, job)

      expect(mocks.sendConversionEvent).toHaveBeenCalledWith({
        timeoutMs: 60_000,
        datasetId: "dataset-1",
        accessToken: "token-1",
        event: {
          eventName: "Lead",
          occurredAt: whatsappPendingEvent.occurredAt,
          eventId: "flow:step-1:ci-1:20260810",
          actionSource: "email",
          userData: CONTACT_1_USER_DATA,
        },
      })
      expect(mocks.finishSending).toHaveBeenCalledWith({
        id: "mce-1",
        workspaceId: "ws-1",
        claimToken: expect.any(String),
        carriedTestCode: false,
        to: "sent",
        capiSentAt: expect.any(Date),
        datasetId: expect.any(String),
      })
    })

    test("skips a whatsapp event whose contact has no ctwa_clid", async () => {
      mocks.findContactInbox.mockResolvedValue({
        ...whatsappContactInbox,
        referral: null,
      })

      await handleSendMetaCapiEvent(jobData, job)

      expect(mocks.finishSending).toHaveBeenCalledWith({
        id: "mce-1",
        workspaceId: "ws-1",
        claimToken: expect.any(String),
        to: "skipped_no_identity",
      })
      expect(mocks.ensureDatasetId).not.toHaveBeenCalled()
      expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    })

    test("no ctwa_clid wins over missing scope: skipped_no_identity before any scope work", async () => {
      // A whatsapp contact with neither a ctwa_clid nor CAPI scope must be
      // terminally skipped_no_identity (the harder, unsendable constraint), and
      // the handler must NOT spend a debug-token scope refresh on an event it
      // can never send — so refreshCapiScopeCache is never reached.
      mocks.findContactInbox.mockResolvedValue({
        ...whatsappContactInbox,
        referral: null,
      })
      mocks.refreshCapiScopeCache.mockResolvedValue({
        ...whatsappIntegration,
        hasCapiScope: false,
      })

      await handleSendMetaCapiEvent(jobData, job)

      expect(mocks.finishSending).toHaveBeenCalledWith({
        id: "mce-1",
        workspaceId: "ws-1",
        claimToken: expect.any(String),
        to: "skipped_no_identity",
      })
      expect(mocks.refreshCapiScopeCache).not.toHaveBeenCalled()
      expect(mocks.ensureDatasetId).not.toHaveBeenCalled()
      expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    })

    test("sends a whatsapp event without CAPI scope and never refreshes it (Meta is the arbiter)", async () => {
      mocks.findWhatsappIntegration.mockResolvedValue({
        ...whatsappIntegration,
        hasCapiScope: false,
      })

      await handleSendMetaCapiEvent(jobData, job)

      expect(mocks.refreshCapiScopeCache).not.toHaveBeenCalled()
      expect(mocks.sendConversionEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          datasetId: "dataset-1",
          accessToken: "token-1",
        }),
      )
      expect(mocks.finishSending).toHaveBeenCalledWith({
        id: "mce-1",
        workspaceId: "ws-1",
        claimToken: expect.any(String),
        carriedTestCode: false,
        to: "sent",
        capiSentAt: expect.any(Date),
        datasetId: expect.any(String),
      })
    })

    test("a whatsapp integration without a disconnect flag still sends", async () => {
      // Happy path sanity check now that whatsapp rows carry
      // `capiDisconnectedAt` (v1.7): unset must not skip the send.
      await handleSendMetaCapiEvent(jobData, job)

      expect(mocks.finishSending).not.toHaveBeenCalledWith(
        expect.objectContaining({ to: "skipped_disconnected" }),
      )
      expect(mocks.sendConversionEvent).toHaveBeenCalled()
    })

    test("a user-disconnected whatsapp integration skips the event without sending", async () => {
      // v1.7 — WhatsApp is now a full CAPI connect peer of messenger/
      // instagram: a user Disconnect on the WhatsApp CAPI tab must gate the
      // send the same way it does for messenger/instagram.
      mocks.findWhatsappIntegration.mockResolvedValue({
        ...whatsappIntegration,
        capiDisconnectedAt: new Date("2026-08-14T00:00:00.000Z"),
      })

      await handleSendMetaCapiEvent(jobData, job)

      expect(mocks.finishSending).toHaveBeenCalledWith({
        id: "mce-1",
        workspaceId: "ws-1",
        claimToken: expect.any(String),
        to: "skipped_disconnected",
      })
      expect(mocks.refreshCapiScopeCache).not.toHaveBeenCalled()
      expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    })

    test("sends a manual-token whatsapp event with a stored dataset without refreshing scope", async () => {
      mocks.findWhatsappIntegration.mockResolvedValue({
        ...whatsappIntegration,
        datasetId: "dataset-manual",
        capiAccessToken: { encrypted: true },
        hasCapiScope: false,
      })
      mocks.resolveCapiAccessToken.mockResolvedValue({
        accessToken: "manual-token-1",
        source: "manual",
      })

      await handleSendMetaCapiEvent(jobData, job)

      expect(mocks.refreshCapiScopeCache).not.toHaveBeenCalled()
      expect(mocks.ensureDatasetId).not.toHaveBeenCalled()
      expect(mocks.ensureDataset).not.toHaveBeenCalled()
      expect(mocks.sendConversionEvent).toHaveBeenCalledWith({
        timeoutMs: 60_000,
        datasetId: "dataset-manual",
        accessToken: "manual-token-1",
        event: {
          eventName: "LeadSubmitted",
          occurredAt: whatsappPendingEvent.occurredAt,
          eventId: "flow:step-1:ci-1:20260810",
          messagingChannel: "whatsapp",
          wabaId: "waba-1",
          ctwaClid: "clid-1",
          userData: CONTACT_1_USER_DATA,
        },
      })
      expect(mocks.finishSending).toHaveBeenCalledWith({
        id: "mce-1",
        workspaceId: "ws-1",
        claimToken: expect.any(String),
        carriedTestCode: false,
        to: "sent",
        capiSentAt: expect.any(Date),
        datasetId: expect.any(String),
      })
    })

    test("skips a manual-token whatsapp event without a stored dataset", async () => {
      mocks.resolveCapiAccessToken.mockResolvedValue({
        accessToken: "manual-token-1",
        source: "manual",
      })

      await handleSendMetaCapiEvent(jobData, job)

      expect(mocks.finishSending).toHaveBeenCalledWith({
        id: "mce-1",
        workspaceId: "ws-1",
        claimToken: expect.any(String),
        to: "skipped_no_scope",
      })
      expect(mocks.refreshCapiScopeCache).not.toHaveBeenCalled()
      expect(mocks.ensureDatasetId).not.toHaveBeenCalled()
      expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    })
  })
})
