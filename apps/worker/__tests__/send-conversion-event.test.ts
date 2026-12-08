import { metaCapiSweepErrors } from "@chatbotx.io/business/meta-conversions/failure-reason"
import type { MetaCapiChannel } from "@chatbotx.io/utils/meta-capi"
import { beforeEach, describe, expect, test, vi } from "vitest"

const classifyFake = vi.hoisted(
  () =>
    (error: unknown): "answered" | "notSent" | "unknown" | "local" => {
      const name = error instanceof Error ? error.name : ""
      if (name === "NoAnswer") {
        return "unknown"
      }
      // An error that is not the provider client's own (a database error).
      if (name === "Local") {
        return "local"
      }
      return name === "NotSent" ? "notSent" : "answered"
    },
)

const mocks = vi.hoisted(() => ({
  findWorkspaceEvent: vi.fn(),
  claimForSending: vi.fn(),
  markSendStarted: vi.fn(),
  releaseClaim: vi.fn(),
  updateCapiStatus: vi.fn(),
  findWorkspaceIntegration: vi.fn(),
  ensureDatasetId: vi.fn(),
  withBlockedOwnerGuard: vi.fn(
    async (_workspaceId: string | undefined, fn: () => Promise<void>) =>
      await fn(),
  ),
  ensureDataset: vi.fn(),
  sendConversionEvent: vi.fn(),
  defaultQueueAdd: vi.fn(),
  // Messenger/Instagram CAPI send branch (Phase 3).
  findMessengerIntegration: vi.fn(),
  findInstagramIntegration: vi.fn(),
  findContactInbox: vi.fn(),
  findContactByIdForWorkspace: vi.fn(),
  resolveCapiAccessToken: vi.fn(),
  resolveCapiScopeState: vi.fn(),
  metaEnsureDatasetId: vi.fn(),
  metaEnsureDataset: vi.fn(),
  metaSendConversionEvent: vi.fn(),
  refreshCapiScopeCache: vi.fn(),
  findWorkspaceById: vi.fn(),
  logProviderError: vi.fn(),
}))

vi.mock("@chatbotx.io/business/meta-conversions/delivery", () => ({
  findEventIntegration: async (
    channel: MetaCapiChannel,
    input: { integrationId: string; workspaceId: string },
  ) => {
    const resolvers = {
      messenger: mocks.findMessengerIntegration,
      instagram: mocks.findInstagramIntegration,
      whatsapp: mocks.findWorkspaceIntegration,
    }
    return (
      (await resolvers[channel]({
        id: input.integrationId,
        workspaceId: input.workspaceId,
      })) ?? null
    )
  },
}))

vi.mock("@chatbotx.io/business/error-log", () => ({
  logProviderError: (...args: unknown[]) => mocks.logProviderError(...args),
}))

vi.mock("@chatbotx.io/business/conversions/terminal-transition", () => ({
  adsConversionTerminalTransition: mocks.updateCapiStatus,
}))

vi.mock("@chatbotx.io/business", async () => {
  const actual = await vi.importActual<typeof import("@chatbotx.io/business")>(
    "@chatbotx.io/business",
  )
  return {
    ...actual,
    adsConversionService: {
      findWorkspaceEvent: mocks.findWorkspaceEvent,
      claimForSending: mocks.claimForSending,
      markSendStarted: mocks.markSendStarted,
      releaseClaim: mocks.releaseClaim,
    },
    integrationWhatsappService: {
      findWorkspaceIntegration: mocks.findWorkspaceIntegration,
      ensureDatasetId: mocks.ensureDatasetId,
    },
    messengerIntegrationService: {
      findByIdForWorkspace: mocks.findMessengerIntegration,
    },
    instagramIntegrationService: {
      findByIdForWorkspace: mocks.findInstagramIntegration,
    },
    contactInboxService: {
      findByUncached: mocks.findContactInbox,
    },
    contactService: {
      findById: mocks.findContactByIdForWorkspace,
    },
    metaConversionsService: {
      ensureDatasetId: mocks.metaEnsureDatasetId,
      refreshCapiScopeCache: mocks.refreshCapiScopeCache,
    },
    resolveCapiAccessTokenForChannel: mocks.resolveCapiAccessToken,
    resolveCapiScopeStateForChannel: mocks.resolveCapiScopeState,
    withBlockedOwnerGuard: mocks.withBlockedOwnerGuard,
    workspaceService: {
      findById: mocks.findWorkspaceById,
    },
  }
})

vi.mock("@chatbotx.io/integration-meta-conversions", () => ({
  buildDatasetName: (name: string) =>
    name.trim() ? `${name.trim()} Event Data` : "Event Data",
  ensureDataset: mocks.metaEnsureDataset,
  sendConversionEvent: mocks.metaSendConversionEvent,
  // A transport failure (a bare Error origin) is the one with no answer from Meta.
  classifySendFailure: (error: unknown) => classifyFake(error),
}))

vi.mock("@chatbotx.io/integration-whatsapp/api/conversions", () => ({
  ensureDataset: mocks.ensureDataset,
  sendConversionEvent: mocks.sendConversionEvent,
  classifySendFailure: (error: unknown) => classifyFake(error),
}))

vi.mock("@chatbotx.io/integration-messenger", () => ({
  debugToken: vi.fn(),
  hasPageEventsScope: vi.fn(),
  toAppAccessToken: vi.fn(),
}))

vi.mock("@chatbotx.io/integration-instagram-facebook", () => ({
  debugToken: vi.fn(),
  hasInstagramManageEventsScope: vi.fn(),
  toAppAccessToken: vi.fn(),
}))

vi.mock("@chatbotx.io/integration-whatsapp/api/auth", () => ({
  debugTokenOrThrow: vi.fn(),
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

const { handleSendConversionEvent } = await import(
  "../src/integration/handlers/ads-conversion/send-conversion-event"
)
const { logger } = await import("../src/lib/logger")

const jobData = {
  adsConversionEventId: "ace-1",
  workspaceId: "ws-1",
}

const pendingEvent = {
  id: "ace-1",
  workspaceId: "ws-1",
  integrationWhatsappId: "iw-1",
  wabaId: "waba-1",
  eventType: "purchase" as const,
  occurredAt: new Date("2026-08-10T10:00:00.000Z"),
  sourceEventId: "source-1",
  ctwaClid: "clid-1",
  currency: "USD",
  value: "12.34",
  capiStatus: "pending" as const,
}

const integration = {
  id: "iw-1",
  workspaceId: "ws-1",
  wabaId: "waba-1",
  hasCapiScope: true,
  auth: {
    version: "v23.0",
    tokens: { accessToken: "token-1" },
    metadata: { wabaId: "waba-1" },
  },
}

describe("handleSendConversionEvent", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findWorkspaceEvent.mockResolvedValue(pendingEvent)
    // The claim returns the row the job just read, now `sending`.
    mocks.claimForSending.mockImplementation(async () => {
      const event = await mocks.findWorkspaceEvent()
      return event && { ...event, capiStatus: "sending" }
    })
    mocks.markSendStarted.mockResolvedValue(true)
    mocks.releaseClaim.mockResolvedValue({ id: "ace-1" })
    mocks.findWorkspaceIntegration.mockResolvedValue(integration)
    mocks.resolveCapiAccessToken.mockResolvedValue({
      accessToken: "token-1",
      source: "oauth",
    })
    mocks.resolveCapiScopeState.mockResolvedValue({
      hasCapiScope: true,
      capiScopeCheckedAt: null,
    })
    mocks.ensureDatasetId.mockResolvedValue("dataset-1")
    mocks.sendConversionEvent.mockResolvedValue(undefined)
    mocks.updateCapiStatus.mockResolvedValue({ id: "ace-1" })
    mocks.findWorkspaceById.mockResolvedValue({
      id: "ws-1",
      capiLimitedDataUse: false,
    })
  })

  test("sends a pending event and marks it sent", async () => {
    await handleSendConversionEvent(jobData)

    expect(mocks.withBlockedOwnerGuard).toHaveBeenCalledWith(
      "ws-1",
      expect.any(Function),
    )
    expect(mocks.ensureDatasetId).toHaveBeenCalledWith({
      id: "iw-1",
      workspaceId: "ws-1",
      provision: expect.any(Function),
    })
    expect(mocks.sendConversionEvent).toHaveBeenCalledWith({
      timeoutMs: 60_000,
      datasetId: "dataset-1",
      accessToken: "token-1",
      version: "v23.0",
      event: {
        eventType: "purchase",
        occurredAt: pendingEvent.occurredAt,
        sourceEventId: "source-1",
        ctwaClid: "clid-1",
        wabaId: "waba-1",
        currency: "USD",
        value: "12.34",
        userData: undefined,
        limitedDataUse: false,
        orderId: undefined,
        contents: undefined,
      },
    })
    expect(mocks.updateCapiStatus).toHaveBeenCalledWith({
      id: "ace-1",
      workspaceId: "ws-1",
      from: "sending",
      claimToken: expect.any(String),
      to: "sent",
      capiSentAt: expect.any(Date),
    })
  })

  test("threads limitedDataUse: true from the workspace onto the whatsapp conversion event payload", async () => {
    mocks.findWorkspaceById.mockResolvedValue({
      id: "ws-1",
      capiLimitedDataUse: true,
    })

    await handleSendConversionEvent(jobData)

    expect(mocks.sendConversionEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({ limitedDataUse: true }),
      }),
    )
  })

  test("a workspace read failure propagates (throws) instead of sending with the wrong LDU state", async () => {
    mocks.findWorkspaceById.mockRejectedValue(
      new Error("workspace read failed"),
    )

    await expect(handleSendConversionEvent(jobData)).rejects.toThrow(
      "workspace read failed",
    )

    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.updateCapiStatus).not.toHaveBeenCalledWith(
      expect.objectContaining({ to: "failed" }),
    )
  })

  test("creates the dataset with the token chosen by ensureDatasetId", async () => {
    // `ensureDatasetId` owns token selection (system-user token + fallback); the
    // handler's provision callback just performs the create with the given token.
    mocks.ensureDatasetId.mockImplementation(
      async (input: {
        provision: (params: {
          wabaId: string
          wabaName: string
          accessToken: string
        }) => Promise<string>
      }) =>
        await input.provision({
          wabaId: "waba-1",
          wabaName: "Shop Tran",
          accessToken: "wa-system-token",
        }),
    )
    mocks.ensureDataset.mockResolvedValue("dataset-1")

    await handleSendConversionEvent(jobData)

    expect(mocks.ensureDataset).toHaveBeenCalledWith({
      wabaId: "waba-1",
      accessToken: "wa-system-token",
      datasetName: "Shop Tran Event Data",
      version: "v23.0",
    })
  })

  test("sends a whatsapp event without CAPI scope and never resolves it (Meta is the arbiter)", async () => {
    mocks.findWorkspaceIntegration.mockResolvedValue({
      ...integration,
      hasCapiScope: false,
    })
    mocks.resolveCapiScopeState.mockResolvedValue({
      hasCapiScope: false,
      capiScopeCheckedAt: null,
    })

    await handleSendConversionEvent(jobData)

    expect(mocks.resolveCapiScopeState).not.toHaveBeenCalled()
    expect(mocks.sendConversionEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        datasetId: "dataset-1",
        accessToken: "token-1",
      }),
    )
    expect(mocks.updateCapiStatus).toHaveBeenCalledWith({
      id: "ace-1",
      workspaceId: "ws-1",
      from: "sending",
      claimToken: expect.any(String),
      to: "sent",
      capiSentAt: expect.any(Date),
    })
  })

  test("marks a user-disconnected whatsapp integration failed without resolving a token or sending", async () => {
    mocks.findWorkspaceIntegration.mockResolvedValue({
      ...integration,
      capiDisconnectedAt: new Date("2026-08-01T00:00:00.000Z"),
    })

    await handleSendConversionEvent(jobData)

    expect(mocks.updateCapiStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "ace-1",
        to: "failed",
        capiError: metaCapiSweepErrors.notConnected,
      }),
    )
    expect(mocks.resolveCapiAccessToken).not.toHaveBeenCalled()
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
  })

  test("marks terminal failures failed and logs them", async () => {
    mocks.sendConversionEvent.mockRejectedValue(new Error("invalid token"))

    await handleSendConversionEvent(jobData)

    expect(mocks.updateCapiStatus).toHaveBeenCalledWith({
      id: "ace-1",
      workspaceId: "ws-1",
      from: "sending",
      claimToken: expect.any(String),
      to: "failed",
    })
    expect(mocks.logProviderError).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "whatsapp",
        workspaceId: "ws-1",
        httpCode: "400",
      }),
    )
    // Deliberately identity-free on this branch: `resolveWhatsappUserData`
    // never returns the contact inbox it resolves, and `contactInboxId` is
    // nullable here anyway. What failed is the `ctwaClid`/WABA, not a person.
    expect(mocks.logProviderError).toHaveBeenCalledWith(
      expect.objectContaining({
        contactId: undefined,
        sourceId: undefined,
      }),
    )
  })

  test("Codex #7 regression: the terminal-failure log NEVER serializes the raw error object (only a sanitized message+code record)", async () => {
    // A realistic Graph/WhatsApp HTTP error whose `origin` carries the
    // outgoing request — including an Authorization header for a manual CAPI
    // token — plus, for good measure, a `contact` property, simulating the
    // worst case where a raw error accidentally captured PII. None of this
    // may reach `logger.warn`.
    const dangerousError = Object.assign(new Error("Graph API rejected"), {
      code: "OAuthException",
      origin: {
        request: {
          headers: {
            Authorization: "Bearer super-secret-manual-capi-token",
          },
        },
      },
      contact: { email: "user@example.com", phoneNumber: "+15551234567" },
    })
    mocks.sendConversionEvent.mockRejectedValue(dangerousError)

    await handleSendConversionEvent(jobData)

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        adsConversionEventId: "ace-1",
        workspaceId: "ws-1",
        err: { message: "Graph API rejected", code: "OAuthException" },
      }),
      "Ads conversion event marked failed",
    )

    // Belt-and-suspenders: serialize every actual logger.warn call and
    // confirm none of the sensitive substrings ever appear.
    const serializedCalls = JSON.stringify(
      (logger.warn as ReturnType<typeof vi.fn>).mock.calls,
    )
    expect(serializedCalls).not.toContain("super-secret-manual-capi-token")
    expect(serializedCalls).not.toContain("Authorization")
    expect(serializedCalls).not.toContain("user@example.com")
    expect(serializedCalls).not.toContain("+15551234567")
    expect(serializedCalls).not.toContain("origin")
  })

  test("throws retryable failures so BullMQ retries", async () => {
    const retryableError = Object.assign(new Error("rate limited"), {
      retryable: true,
    })
    mocks.sendConversionEvent.mockRejectedValue(retryableError)

    await expect(handleSendConversionEvent(jobData)).rejects.toThrow(
      "rate limited",
    )

    expect(mocks.updateCapiStatus).not.toHaveBeenCalledWith(
      expect.objectContaining({ to: "failed" }),
    )
  })

  test("marks failed when the provider refuses dataset provisioning", async () => {
    mocks.ensureDatasetId.mockRejectedValue(new Error("dataset forbidden"))

    await handleSendConversionEvent(jobData)

    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.updateCapiStatus).toHaveBeenCalledWith({
      id: "ace-1",
      workspaceId: "ws-1",
      from: "sending",
      claimToken: expect.any(String),
      to: "failed",
    })
  })

  test("gives the lease back and retries when our own code fails before the request", async () => {
    const dbError = Object.assign(new Error("pool timeout"), { name: "Local" })
    mocks.ensureDatasetId.mockRejectedValue(dbError)

    await expect(handleSendConversionEvent(jobData)).rejects.toThrow(
      "pool timeout",
    )

    expect(mocks.releaseClaim).toHaveBeenCalledOnce()
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.updateCapiStatus).not.toHaveBeenCalledWith(
      expect.objectContaining({ to: "failed" }),
    )
    expect(mocks.logProviderError).not.toHaveBeenCalled()
  })

  test("hands the event back to pending, not failed, when our own code fails before the request on the last attempt", async () => {
    const dbError = Object.assign(new Error("pool timeout"), { name: "Local" })
    mocks.ensureDatasetId.mockRejectedValue(dbError)

    await handleSendConversionEvent(jobData, true)

    expect(mocks.releaseClaim).toHaveBeenCalledOnce()
    expect(mocks.updateCapiStatus).not.toHaveBeenCalledWith(
      expect.objectContaining({ to: "failed" }),
    )
    expect(mocks.logProviderError).not.toHaveBeenCalled()
  })

  test("rethrows retryable dataset provisioning errors for retry", async () => {
    const retryableError = Object.assign(new Error("dataset rate limited"), {
      retryable: true,
    })
    mocks.ensureDatasetId.mockRejectedValue(retryableError)

    await expect(handleSendConversionEvent(jobData)).rejects.toThrow(
      "dataset rate limited",
    )
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.updateCapiStatus).not.toHaveBeenCalledWith(
      expect.objectContaining({ to: "failed" }),
    )
  })

  test("completes when the conditional sent update loses", async () => {
    mocks.updateCapiStatus.mockResolvedValue(null)

    await expect(handleSendConversionEvent(jobData)).resolves.toBeUndefined()
  })

  test("whatsapp: enriches with hashed customer-info when contactInboxId resolves to a valid, in-workspace/in-inbox contact", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue({
      ...pendingEvent,
      contactInboxId: "ci-wa-1",
    })
    mocks.findWorkspaceIntegration.mockResolvedValue({
      ...integration,
      inboxId: "inbox-wa-1",
    })
    mocks.findContactInbox.mockResolvedValue({
      id: "ci-wa-1",
      contactId: "contact-1",
      inboxId: "inbox-wa-1",
    })
    mocks.findContactByIdForWorkspace.mockResolvedValue({
      id: "contact-1",
      email: "john_smith@gmail.com",
    })

    await handleSendConversionEvent(jobData)

    expect(mocks.findContactInbox).toHaveBeenCalledWith({
      where: { id: "ci-wa-1" },
    })
    expect(mocks.findContactByIdForWorkspace).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "contact-1",
    })
    expect(mocks.sendConversionEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({
          userData: {
            em: [
              "62a14e44f765419d10fea99367361a727c12365e2520f32218d505ed9aa0f62f",
            ],
            external_id: [
              "35cbf2467d4fcab72620da43ded47984b0b3edfca1fa34c3fe43dd4917165d8a",
            ],
          },
        }),
      }),
    )
  })

  test("whatsapp: omits userData when the event has no contactInboxId (core send is unaffected)", async () => {
    await handleSendConversionEvent(jobData)

    expect(mocks.findContactInbox).not.toHaveBeenCalled()
    expect(mocks.sendConversionEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({ userData: undefined }),
      }),
    )
  })

  test("whatsapp: omits userData when the contact inbox belongs to a different inbox than the resolved integration (never leaks foreign-tenant PII)", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue({
      ...pendingEvent,
      contactInboxId: "ci-wa-1",
    })
    mocks.findWorkspaceIntegration.mockResolvedValue({
      ...integration,
      inboxId: "inbox-wa-1",
    })
    mocks.findContactInbox.mockResolvedValue({
      id: "ci-wa-1",
      contactId: "contact-1",
      inboxId: "inbox-other",
    })
    mocks.findContactByIdForWorkspace.mockResolvedValue({
      id: "contact-1",
      email: "john_smith@gmail.com",
    })

    await handleSendConversionEvent(jobData)

    // The core send still succeeds — only the optional enrichment is
    // skipped (Phase 0 protects PII, never blocks an already-valid send).
    expect(mocks.sendConversionEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({ userData: undefined }),
      }),
    )
    expect(mocks.updateCapiStatus).toHaveBeenCalledWith(
      expect.objectContaining({ to: "sent" }),
    )
  })

  test("missing event is a no-op", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(null)

    await handleSendConversionEvent(jobData)

    expect(mocks.findWorkspaceIntegration).not.toHaveBeenCalled()
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
  })

  test("non-pending event is a no-op", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue({
      ...pendingEvent,
      capiStatus: "sent",
    })

    await handleSendConversionEvent(jobData)

    expect(mocks.findWorkspaceIntegration).not.toHaveBeenCalled()
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
  })
})

describe("handleSendConversionEvent — messenger/instagram (Phase 3)", () => {
  const messengerEvent = {
    id: "ace-2",
    workspaceId: "ws-1",
    channel: "messenger" as const,
    integrationMessengerId: "im-1",
    integrationInstagramId: null,
    eventType: "lead" as const,
    occurredAt: new Date("2026-08-10T10:00:00.000Z"),
    sourceEventId: "source-2",
    contactInboxId: "ci-1",
    currency: null,
    value: null,
    capiStatus: "pending" as const,
  }

  const instagramEvent = {
    ...messengerEvent,
    id: "ace-3",
    channel: "instagram" as const,
    integrationMessengerId: null,
    integrationInstagramId: "ii-1",
    sourceEventId: "source-3",
  }

  const messengerIntegration = {
    id: "im-1",
    workspaceId: "ws-1",
    inboxId: "inbox-1",
    pageId: "page-1",
    hasCapiScope: true,
    datasetId: "meta-dataset-1",
  }

  const instagramIntegration = {
    id: "ii-1",
    workspaceId: "ws-1",
    inboxId: "inbox-1",
    igId: "ig-1",
    hasCapiScope: true,
    datasetId: "meta-dataset-1",
  }

  const contactInbox = {
    id: "ci-1",
    sourceId: "psid-1",
    contactId: "contact-1",
    inboxId: "inbox-1",
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findMessengerIntegration.mockResolvedValue(messengerIntegration)
    mocks.findInstagramIntegration.mockResolvedValue(instagramIntegration)
    mocks.findContactInbox.mockResolvedValue(contactInbox)
    // Workspace-scoped: resolving a truthy row here is what asserts the
    // contact inbox's contact actually belongs to `event.workspaceId`.
    mocks.findContactByIdForWorkspace.mockResolvedValue({
      id: "contact-1",
      workspaceId: "ws-1",
    })
    mocks.resolveCapiAccessToken.mockResolvedValue({
      accessToken: "manual-token-1",
      source: "manual",
    })
    mocks.metaSendConversionEvent.mockResolvedValue(undefined)
    mocks.updateCapiStatus.mockResolvedValue({ id: "ace-2" })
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

  test("threads limitedDataUse: true from the workspace onto the messenger conversion event payload", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(messengerEvent)
    mocks.findWorkspaceById.mockResolvedValue({
      id: "ws-1",
      capiLimitedDataUse: true,
    })

    await handleSendConversionEvent({
      adsConversionEventId: "ace-2",
      workspaceId: "ws-1",
    })

    expect(mocks.metaSendConversionEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({ limitedDataUse: true }),
      }),
    )
  })

  test("a workspace read failure propagates (throws) instead of sending with the wrong LDU state", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(messengerEvent)
    mocks.findWorkspaceById.mockRejectedValue(
      new Error("workspace read failed"),
    )

    await expect(
      handleSendConversionEvent({
        adsConversionEventId: "ace-2",
        workspaceId: "ws-1",
      }),
    ).rejects.toThrow("workspace read failed")

    expect(mocks.metaSendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.updateCapiStatus).not.toHaveBeenCalledWith(
      expect.objectContaining({ to: "failed" }),
    )
  })

  test("still skips a messenger event without CAPI scope on an oauth token", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(messengerEvent)
    mocks.resolveCapiAccessToken.mockResolvedValue({
      accessToken: "oauth-token-1",
      source: "oauth",
    })
    mocks.refreshCapiScopeCache.mockResolvedValue({
      ...messengerIntegration,
      hasCapiScope: false,
    })

    await handleSendConversionEvent({
      adsConversionEventId: "ace-2",
      workspaceId: "ws-1",
    })

    expect(mocks.refreshCapiScopeCache).toHaveBeenCalled()
    expect(mocks.updateCapiStatus).toHaveBeenCalledWith({
      id: "ace-2",
      workspaceId: "ws-1",
      from: "sending",
      claimToken: expect.any(String),
      to: "skipped_no_scope",
    })
    expect(mocks.metaSendConversionEvent).not.toHaveBeenCalled()
  })

  test("sends a messenger conversion event using page identity + contact PSID", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(messengerEvent)

    await handleSendConversionEvent({
      adsConversionEventId: "ace-2",
      workspaceId: "ws-1",
    })

    expect(mocks.findMessengerIntegration).toHaveBeenCalledWith({
      id: "im-1",
      workspaceId: "ws-1",
    })
    expect(mocks.findContactInbox).toHaveBeenCalledWith({
      where: { id: "ci-1" },
    })
    expect(mocks.metaSendConversionEvent).toHaveBeenCalledWith({
      timeoutMs: 60_000,
      datasetId: "meta-dataset-1",
      accessToken: "manual-token-1",
      event: {
        eventName: "LeadSubmitted",
        occurredAt: messengerEvent.occurredAt,
        eventId: "source-2",
        currency: null,
        value: null,
        messagingChannel: "messenger",
        pageId: "page-1",
        pageScopedUserId: "psid-1",
        userData: { external_id: [CONTACT_1_EXTERNAL_ID_HASH] },
        limitedDataUse: false,
        orderId: undefined,
        contents: undefined,
      },
    })
    expect(mocks.updateCapiStatus).toHaveBeenCalledWith({
      id: "ace-2",
      workspaceId: "ws-1",
      from: "sending",
      claimToken: expect.any(String),
      to: "sent",
      capiSentAt: expect.any(Date),
    })
  })

  test("sends an instagram Purchase conversion event using ig identity + contact IGSID", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue({
      ...instagramEvent,
      eventType: "purchase" as const,
      currency: "USD",
      value: "9.99",
    })

    await handleSendConversionEvent({
      adsConversionEventId: "ace-3",
      workspaceId: "ws-1",
    })

    expect(mocks.findInstagramIntegration).toHaveBeenCalledWith({
      id: "ii-1",
      workspaceId: "ws-1",
    })
    expect(mocks.metaSendConversionEvent).toHaveBeenCalledWith({
      timeoutMs: 60_000,
      datasetId: "meta-dataset-1",
      accessToken: "manual-token-1",
      event: {
        eventName: "Purchase",
        occurredAt: instagramEvent.occurredAt,
        eventId: "source-3",
        currency: "USD",
        value: "9.99",
        messagingChannel: "instagram",
        instagramBusinessAccountId: "ig-1",
        igSid: "psid-1",
        userData: { external_id: [CONTACT_1_EXTERNAL_ID_HASH] },
        limitedDataUse: false,
        orderId: undefined,
        contents: undefined,
      },
    })
  })

  test("messenger: a terminal failure logs both the contact and its channel-side id", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(messengerEvent)
    mocks.metaSendConversionEvent.mockRejectedValue(new Error("invalid token"))

    await handleSendConversionEvent({
      adsConversionEventId: "ace-2",
      workspaceId: "ws-1",
    })

    expect(mocks.updateCapiStatus).toHaveBeenCalledWith({
      id: "ace-2",
      workspaceId: "ws-1",
      from: "sending",
      claimToken: expect.any(String),
      to: "failed",
    })
    // Unlike the WhatsApp branch, this one validated the contact inbox
    // workspace-scoped before sending, so both ids are safe to persist — and
    // `contactId` is the only one the builder's Error Log table renders, so
    // dropping it leaves the row with an empty Contact column.
    expect(mocks.logProviderError).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "meta-conversions",
        workspaceId: "ws-1",
        httpCode: "400",
        contactId: "contact-1",
        sourceId: "psid-1",
      }),
    )
  })

  test("marks failed when the AdsConversionEvent has no contactInboxId", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue({
      ...messengerEvent,
      contactInboxId: null,
    })

    await handleSendConversionEvent({
      adsConversionEventId: "ace-2",
      workspaceId: "ws-1",
    })

    expect(mocks.findContactInbox).not.toHaveBeenCalled()
    expect(mocks.metaSendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.updateCapiStatus).toHaveBeenCalledWith({
      id: "ace-2",
      workspaceId: "ws-1",
      from: "sending",
      claimToken: expect.any(String),
      to: "failed",
      capiError: metaCapiSweepErrors.noClickId,
    })
  })

  test("marks failed when the contact inbox is not found", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(messengerEvent)
    mocks.findContactInbox.mockResolvedValue(undefined)

    await handleSendConversionEvent({
      adsConversionEventId: "ace-2",
      workspaceId: "ws-1",
    })

    expect(mocks.metaSendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.updateCapiStatus).toHaveBeenCalledWith({
      id: "ace-2",
      workspaceId: "ws-1",
      from: "sending",
      claimToken: expect.any(String),
      to: "failed",
      capiError: metaCapiSweepErrors.noClickId,
    })
  })

  test("marks failed when the messenger integration id is missing", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue({
      ...messengerEvent,
      integrationMessengerId: null,
    })

    await handleSendConversionEvent({
      adsConversionEventId: "ace-2",
      workspaceId: "ws-1",
    })

    expect(mocks.findMessengerIntegration).not.toHaveBeenCalled()
    expect(mocks.updateCapiStatus).toHaveBeenCalledWith({
      id: "ace-2",
      workspaceId: "ws-1",
      from: "sending",
      claimToken: expect.any(String),
      to: "failed",
      capiError: metaCapiSweepErrors.notConnected,
    })
  })

  test("marks failed when the messenger integration is not found", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(messengerEvent)
    mocks.findMessengerIntegration.mockResolvedValue(null)

    await handleSendConversionEvent({
      adsConversionEventId: "ace-2",
      workspaceId: "ws-1",
    })

    expect(mocks.metaSendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.updateCapiStatus).toHaveBeenCalledWith({
      id: "ace-2",
      workspaceId: "ws-1",
      from: "sending",
      claimToken: expect.any(String),
      to: "failed",
      capiError: metaCapiSweepErrors.notConnected,
    })
  })

  test("marks failed when the contact inbox's contact belongs to a different workspace", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(messengerEvent)
    // `contactInboxService.findByUncached` is looked up by id alone, with no
    // workspace scoping — simulate a foreign/stale contactInboxId by having
    // the workspace-scoped contact lookup come back empty.
    mocks.findContactByIdForWorkspace.mockResolvedValue(undefined)

    await handleSendConversionEvent({
      adsConversionEventId: "ace-2",
      workspaceId: "ws-1",
    })

    expect(mocks.findContactByIdForWorkspace).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "contact-1",
    })
    expect(mocks.metaSendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.updateCapiStatus).toHaveBeenCalledWith({
      id: "ace-2",
      workspaceId: "ws-1",
      from: "sending",
      claimToken: expect.any(String),
      to: "failed",
      capiError: metaCapiSweepErrors.noClickId,
    })
  })

  test("marks failed when the contact inbox belongs to a different inbox than the resolved integration", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue(messengerEvent)
    // Same workspace, but the contact inbox's inbox does not match the
    // messenger integration's inbox — e.g. a contactInboxId that drifted to
    // a different page/integration within the same workspace.
    mocks.findContactInbox.mockResolvedValue({
      ...contactInbox,
      inboxId: "inbox-other",
    })

    await handleSendConversionEvent({
      adsConversionEventId: "ace-2",
      workspaceId: "ws-1",
    })

    expect(mocks.metaSendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.updateCapiStatus).toHaveBeenCalledWith({
      id: "ace-2",
      workspaceId: "ws-1",
      from: "sending",
      claimToken: expect.any(String),
      to: "failed",
      capiError: metaCapiSweepErrors.noClickId,
    })
  })
})

describe("handleSendConversionEvent — the send lease", () => {
  const jobData = { adsConversionEventId: "ace-1", workspaceId: "ws-1" }

  const messengerEvent = {
    id: "ace-2",
    workspaceId: "ws-1",
    channel: "messenger" as const,
    integrationMessengerId: "im-1",
    integrationInstagramId: null,
    eventType: "lead" as const,
    occurredAt: new Date("2026-08-10T10:00:00.000Z"),
    sourceEventId: "source-2",
    contactInboxId: "ci-1",
    currency: null,
    value: null,
    capiStatus: "pending" as const,
  }

  /** The error of a request that got no HTTP answer, as both providers' `isOutcomeUnknownError` read it. */
  const noAnswer = () =>
    Object.assign(new Error("Request timed out"), {
      name: "NoAnswer",
      retryable: true,
    })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findWorkspaceEvent.mockResolvedValue(pendingEvent)
    mocks.claimForSending.mockImplementation(async () => {
      const event = await mocks.findWorkspaceEvent()
      return event && { ...event, capiStatus: "sending" }
    })
    mocks.markSendStarted.mockResolvedValue(true)
    mocks.releaseClaim.mockResolvedValue({ id: "ace-1" })
    mocks.findWorkspaceIntegration.mockResolvedValue(integration)
    mocks.findMessengerIntegration.mockResolvedValue({
      id: "im-1",
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      pageId: "page-1",
      hasCapiScope: true,
      datasetId: "meta-dataset-1",
    })
    mocks.findContactInbox.mockResolvedValue({
      id: "ci-1",
      sourceId: "psid-1",
      contactId: "contact-1",
      inboxId: "inbox-1",
    })
    mocks.findContactByIdForWorkspace.mockResolvedValue({
      id: "contact-1",
      workspaceId: "ws-1",
    })
    mocks.resolveCapiAccessToken.mockResolvedValue({
      accessToken: "token-1",
      source: "oauth",
    })
    mocks.resolveCapiScopeState.mockResolvedValue({
      hasCapiScope: true,
      capiScopeCheckedAt: null,
    })
    mocks.ensureDatasetId.mockResolvedValue("dataset-1")
    mocks.metaEnsureDatasetId.mockResolvedValue("meta-dataset-1")
    mocks.refreshCapiScopeCache.mockImplementation(
      async (_channel: string, integration: object) => integration,
    )
    mocks.sendConversionEvent.mockResolvedValue(undefined)
    mocks.metaSendConversionEvent.mockResolvedValue(undefined)
    mocks.updateCapiStatus.mockResolvedValue({ id: "ace-1" })
    mocks.findWorkspaceById.mockResolvedValue({
      id: "ws-1",
      capiLimitedDataUse: false,
    })
  })

  test("takes the lease once and every write of the send carries its token", async () => {
    await handleSendConversionEvent(jobData)

    expect(mocks.claimForSending).toHaveBeenCalledTimes(1)
    const lease = mocks.claimForSending.mock.calls[0]?.[0]
    expect(lease).toEqual({
      id: "ace-1",
      workspaceId: "ws-1",
      claimToken: expect.any(String),
    })
    expect(mocks.markSendStarted).toHaveBeenCalledWith(lease)
    expect(mocks.updateCapiStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "sending",
        claimToken: lease.claimToken,
        to: "sent",
      }),
    )
  })

  test("a duplicate delivery whose claim another job won sends nothing and writes nothing", async () => {
    mocks.claimForSending.mockResolvedValue(null)

    await handleSendConversionEvent(jobData)

    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.metaSendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.updateCapiStatus).not.toHaveBeenCalled()
    expect(mocks.markSendStarted).not.toHaveBeenCalled()
  })

  test("two deliveries racing for one pending event send it once: only the claim winner reaches the provider", async () => {
    let claimed = false
    mocks.claimForSending.mockImplementation(() => {
      if (claimed) {
        return Promise.resolve(null)
      }
      claimed = true
      return Promise.resolve({ ...pendingEvent, capiStatus: "sending" })
    })

    await Promise.all([
      handleSendConversionEvent(jobData),
      handleSendConversionEvent(jobData),
    ])

    expect(mocks.sendConversionEvent).toHaveBeenCalledTimes(1)
    expect(mocks.updateCapiStatus).toHaveBeenCalledTimes(1)
  })

  test("an event that is already being sent or ended is never claimed", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue({
      ...pendingEvent,
      capiStatus: "sending",
    })

    await handleSendConversionEvent(jobData)

    expect(mocks.claimForSending).not.toHaveBeenCalled()
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
  })

  test("a lease lost between the claim and the request (the stale sweep got there first) sends nothing", async () => {
    mocks.markSendStarted.mockResolvedValue(false)

    await handleSendConversionEvent(jobData)

    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.updateCapiStatus).not.toHaveBeenCalled()
    expect(mocks.releaseClaim).not.toHaveBeenCalled()
  })

  test("stamps the request start before the request", async () => {
    const order: string[] = []
    mocks.markSendStarted.mockImplementation(() => {
      order.push("stamp")
      return Promise.resolve(true)
    })
    mocks.sendConversionEvent.mockImplementation(() => {
      order.push("send")
      return Promise.resolve()
    })

    await handleSendConversionEvent(jobData)

    expect(order).toEqual(["stamp", "send"])
  })

  test.each([
    ["WhatsApp", pendingEvent, () => mocks.sendConversionEvent],
    ["Messenger", messengerEvent, () => mocks.metaSendConversionEvent],
  ])("%s: a request that got no answer ends outcomeUnknown and is never retried", async (_label, event, provider) => {
    mocks.findWorkspaceEvent.mockResolvedValue(event)
    provider().mockRejectedValue(noAnswer())

    await expect(handleSendConversionEvent(jobData)).resolves.toBeUndefined()

    expect(mocks.updateCapiStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "sending",
        to: "failed",
        capiError: "capi:outcomeUnknown",
      }),
    )
    expect(mocks.releaseClaim).not.toHaveBeenCalled()
    expect(provider()).toHaveBeenCalledTimes(1)
  })

  test.each([
    ["WhatsApp", pendingEvent, () => mocks.sendConversionEvent],
    ["Messenger", messengerEvent, () => mocks.metaSendConversionEvent],
  ])("%s: a retryable error Meta answered gives the lease back for the job's retry", async (_label, event, provider) => {
    mocks.findWorkspaceEvent.mockResolvedValue(event)
    provider().mockRejectedValue(
      Object.assign(new Error("busy"), { retryable: true }),
    )

    await expect(handleSendConversionEvent(jobData)).rejects.toThrow("busy")

    // Once: the failure handler gave the lease back, the outer catch does not repeat it.
    expect(mocks.releaseClaim).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: event.id, claimToken: expect.any(String) }),
    )
    expect(mocks.updateCapiStatus).not.toHaveBeenCalled()
  })

  test("a refusal ends the event failed under the lease, without a marker", async () => {
    mocks.sendConversionEvent.mockRejectedValue(new Error("invalid token"))

    await handleSendConversionEvent(jobData)

    const call = mocks.updateCapiStatus.mock.calls[0]?.[0]
    expect(call).toMatchObject({ from: "sending", to: "failed" })
    expect(call).not.toHaveProperty("capiError", expect.any(String))
    expect(mocks.logProviderError).toHaveBeenCalledTimes(1)
  })

  test("a failure before the request started gives the lease back only if no request had started, and rethrows", async () => {
    mocks.findWorkspaceById.mockRejectedValue(
      new Error("workspace read failed"),
    )

    await expect(handleSendConversionEvent(jobData)).rejects.toThrow(
      "workspace read failed",
    )

    expect(mocks.releaseClaim).toHaveBeenCalledWith(
      expect.objectContaining({
        claimToken: expect.any(String),
        onlyUnstarted: true,
      }),
    )
  })

  test("an event whose WhatsApp integration is gone ends failed, as a Messenger one does, instead of being redriven forever", async () => {
    mocks.findWorkspaceIntegration.mockResolvedValue(null)

    await handleSendConversionEvent(jobData)

    expect(mocks.updateCapiStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "sending",
        to: "failed",
        capiError: metaCapiSweepErrors.notConnected,
      }),
    )
    expect(mocks.releaseClaim).not.toHaveBeenCalled()
  })

  test("a lease lost before the failure is recorded writes no Error Log", async () => {
    mocks.sendConversionEvent.mockRejectedValue(new Error("invalid token"))
    mocks.updateCapiStatus.mockResolvedValue(null)

    await handleSendConversionEvent(jobData)

    expect(mocks.logProviderError).not.toHaveBeenCalled()
  })

  test("a lease lost before the send is recorded is logged, never rewritten", async () => {
    mocks.updateCapiStatus.mockResolvedValue(null)

    await handleSendConversionEvent(jobData)

    expect(mocks.sendConversionEvent).toHaveBeenCalledTimes(1)
    expect(mocks.updateCapiStatus).toHaveBeenCalledTimes(1)
  })

  test("a failure while connecting is retried even though the request would have been the first: the lease goes back", async () => {
    mocks.sendConversionEvent.mockRejectedValue(
      Object.assign(new Error("refused"), { name: "NotSent" }),
    )

    await expect(handleSendConversionEvent(jobData)).rejects.toThrow("refused")

    expect(mocks.releaseClaim).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: "ace-1" }),
    )
    expect(mocks.updateCapiStatus).not.toHaveBeenCalled()
  })

  test("a failure before any request was sent on the last attempt hands the lease back to pending for the redrive; it does not end failed", async () => {
    mocks.sendConversionEvent.mockRejectedValue(
      Object.assign(new Error("refused"), { name: "NotSent" }),
    )

    await expect(
      handleSendConversionEvent(jobData, true),
    ).resolves.toBeUndefined()

    expect(mocks.releaseClaim).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ace-1" }),
    )
    expect(mocks.updateCapiStatus).not.toHaveBeenCalled()
  })

  test("on the last attempt a retryable failure ends the event failed instead of leasing it for a retry that never comes", async () => {
    mocks.sendConversionEvent.mockRejectedValue(
      Object.assign(new Error("busy"), { retryable: true }),
    )

    await handleSendConversionEvent(jobData, true)

    expect(mocks.releaseClaim).not.toHaveBeenCalled()
    expect(mocks.updateCapiStatus).toHaveBeenCalledWith(
      expect.objectContaining({ from: "sending", to: "failed" }),
    )
  })

  test("the request is bounded by the queued deadline", async () => {
    await handleSendConversionEvent(jobData)

    expect(mocks.sendConversionEvent).toHaveBeenCalledWith(
      expect.objectContaining({ timeoutMs: 60_000 }),
    )
  })

  test("a database error recording a send Meta accepted is retried inline and the provider is called once", async () => {
    mocks.updateCapiStatus
      .mockRejectedValueOnce(new Error("db blip"))
      .mockResolvedValue({ id: "ace-1" })

    await handleSendConversionEvent(jobData)

    expect(mocks.sendConversionEvent).toHaveBeenCalledTimes(1)
    expect(mocks.updateCapiStatus).toHaveBeenCalledTimes(2)
    expect(mocks.releaseClaim).not.toHaveBeenCalled()
  })

  test("when every attempt to record the send fails the error propagates and the lease is left to the sweep (never released: the request started)", async () => {
    mocks.updateCapiStatus.mockRejectedValue(new Error("db down"))

    await expect(handleSendConversionEvent(jobData)).rejects.toThrow("db down")

    expect(mocks.sendConversionEvent).toHaveBeenCalledTimes(1)
    expect(mocks.releaseClaim).toHaveBeenCalledWith(
      expect.objectContaining({ onlyUnstarted: true }),
    )
  })
})
