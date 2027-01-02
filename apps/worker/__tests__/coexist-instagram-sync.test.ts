import { beforeEach, describe, expect, it, vi } from "vitest"

const {
  mockApplyCoexistActivityUpdates,
  mockBulkImportContacts,
  mockBulkImportMessages,
  mockClaimRun,
  mockFbLoadContext,
  mockFetchConversationMessages,
  mockFindIntegration,
  mockFindResumeCeiling,
  mockFindRunById,
  mockListConversations,
  mockLoadContext,
  mockMarkFailed,
  mockMarkSucceeded,
  mockQueueAdd,
  mockQueueAddBulk,
  mockResolveContact,
  mockResolveContactProfile,
  mockToDiscoveryRow,
  mockToHistoricalMessage,
  mockUpdateProgress,
} = vi.hoisted(() => ({
  mockApplyCoexistActivityUpdates: vi.fn(),
  mockBulkImportContacts: vi.fn(),
  mockBulkImportMessages: vi.fn(),
  mockClaimRun: vi.fn(),
  mockFbLoadContext: vi.fn(),
  mockFetchConversationMessages: vi.fn(),
  mockFindIntegration: vi.fn(),
  mockFindResumeCeiling: vi.fn(),
  mockFindRunById: vi.fn(),
  mockListConversations: vi.fn(),
  mockLoadContext: vi.fn(),
  mockMarkFailed: vi.fn(),
  mockMarkSucceeded: vi.fn(),
  mockQueueAdd: vi.fn(),
  mockQueueAddBulk: vi.fn(),
  mockResolveContact: vi.fn(),
  mockResolveContactProfile: vi.fn(),
  mockToDiscoveryRow: vi.fn(),
  mockToHistoricalMessage: vi.fn(),
  mockUpdateProgress: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  coexistService: {
    claimRunWithNewToken: mockClaimRun,
    findIntegrationForCoexist: mockFindIntegration,
    findResumeCeiling: mockFindResumeCeiling,
    findRunById: mockFindRunById,
    markFailed: mockMarkFailed,
    markSucceeded: mockMarkSucceeded,
    updateProgress: mockUpdateProgress,
  },
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: {
    coexistAttachmentDownload: "coexistAttachmentDownload",
    coexistInstagramSync: "coexistInstagramSync",
  },
  integrationQueue: {
    add: mockQueueAdd,
    addBulk: mockQueueAddBulk,
  },
  LowJobAction: {
    coexistAttachmentDownload: "coexistAttachmentDownload",
    updateContactAvatar: "updateContactAvatar",
  },
  lowQueue: {
    add: mockQueueAdd,
    addBulk: mockQueueAddBulk,
  },
}))

vi.mock("../src/lib/logger", () => ({
  logger: {
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}))

vi.mock("../src/integration/handlers/profile-snapshot/queue", () => ({
  enqueueProfileSnapshotJobs: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("../src/integration/handlers/coexist/bulk-historical-import", () => ({
  applyCoexistActivityUpdates: mockApplyCoexistActivityUpdates,
  bulkImportContacts: mockBulkImportContacts,
  bulkImportMessages: mockBulkImportMessages,
  createHistoricalIdFactory: vi.fn(() => () => "historical-id"),
}))

// `importInstagramMessagePage` (now in `@chatbotx.io/channel-registry/coexist/`)
// reaches the message writer at its business home.
vi.mock("@chatbotx.io/business/coexist/historical-message-import", () => ({
  bulkImportMessages: mockBulkImportMessages,
}))

vi.mock("../src/integration/handlers/coexist/instagram-adapter", () => ({
  instagramCoexistAdapter: {
    channel: "instagram",
    toDiscoveryRow: mockToDiscoveryRow,
    fetchConversationMessages: mockFetchConversationMessages,
    getConversationUpdatedAt: vi.fn(() => new Date("2026-08-01T00:00:00Z")),
    listConversations: mockListConversations,
    loadContext: mockLoadContext,
    resolveContact: mockResolveContact,
    resolveContactProfile: mockResolveContactProfile,
    toHistoricalMessage: mockToHistoricalMessage,
  },
}))

// Provider routing imports the Facebook adapter too; stub it so the native
// (`type: "instagram"`) path stays isolated in this suite.
vi.mock(
  "../src/integration/handlers/coexist/instagram-facebook-adapter",
  () => ({
    instagramFacebookCoexistAdapter: {
      channel: "instagram",
      toDiscoveryRow: vi.fn(),
      fetchConversationMessages: vi.fn(),
      getConversationUpdatedAt: vi.fn(),
      listConversations: vi.fn(),
      loadContext: mockFbLoadContext,
      resolveContact: vi.fn(),
      toHistoricalMessage: vi.fn(),
    },
  }),
)

const { coexistInstagramSync } = await import(
  "../src/integration/handlers/coexist/instagram-sync"
)

const syncData = {
  runId: "run-ig-1",
  integrationId: "integration-ig-1",
  workspaceId: "workspace-1",
}

const contactLink = {
  contactInboxId: "contact-inbox-1",
  contactId: "contact-1",
  conversationId: "conversation-1",
}

describe("coexistInstagramSync", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Routing probe: default to the native Instagram provider for this suite.
    mockFindIntegration.mockResolvedValue({
      channel: "instagram",
      type: "instagram",
    })
    mockLoadContext.mockResolvedValue({
      inbox: { id: "inbox-1" },
      workspaceId: "workspace-1",
      integration: { coexistAiReadsSyncedHistory: false },
      defaultCountry: "VN",
    })
    mockClaimRun.mockResolvedValue({
      attempts: 1,
      currentPageNumber: 0,
      failedCount: 0,
      importedContactCount: 0,
      importedMessageCount: 0,
      lastSyncedAt: null,
      skippedCount: 0,
    })
    mockFindResumeCeiling.mockResolvedValue(null)
    mockFindRunById.mockResolvedValue({
      failedCount: 0,
      importedMessageCount: 2,
      skippedCount: 0,
    })
    mockListConversations.mockResolvedValue({
      conversations: [{ id: "ig-conversation-1" }],
    })
    mockResolveContact.mockReturnValue({
      sourceId: "customer-1",
      firstName: "Customer",
    })
    // A message in these tests carries the discovery row it maps to.
    mockToDiscoveryRow.mockImplementation(
      ({ message }: { message: { row?: unknown } }) =>
        message.row ?? {
          createdAt: null,
          text: null,
          fromCustomer: false,
          hasContent: false,
        },
    )
    // Default: no display name resolved → keep the participant fallback.
    mockResolveContactProfile.mockResolvedValue(null)
    mockBulkImportContacts.mockResolvedValue({
      // `bulkImportContacts` aliases `bulkImportChannelContacts`, which returns
      // BOTH maps: `contactInboxIds` (all contacts — read for message import)
      // and `newContactInboxIds` (only newly inserted — read to enqueue snapshot
      // jobs). The Instagram sync uses both, so the mock must provide both.
      contactInboxIds: new Map([["customer-1", contactLink]]),
      newContactInboxIds: new Map([["customer-1", contactLink]]),
      importedContacts: 1,
      skippedContacts: 0,
    })
    mockBulkImportMessages.mockImplementation(
      async (input: { messages: unknown[] }) => ({
        importedMessages: input.messages.length,
        insertedAttachmentIds: [],
        newestIncomingMessageAt: new Date("2026-08-01T00:00:00Z"),
        newestMessageAt: new Date("2026-08-01T00:00:00Z"),
        oldestMessageAt: new Date("2026-08-01T00:00:00Z"),
        newestMessageId: "100000000000001",
        skippedMessages: 0,
      }),
    )
    mockApplyCoexistActivityUpdates.mockResolvedValue(undefined)
    mockMarkFailed.mockResolvedValue(undefined)
    mockMarkSucceeded.mockResolvedValue(undefined)
    mockQueueAdd.mockResolvedValue(undefined)
    mockQueueAddBulk.mockResolvedValue(undefined)
    mockUpdateProgress.mockResolvedValue(undefined)
  })

  it("walks all message pages within an Instagram conversation", async () => {
    mockFetchConversationMessages
      .mockResolvedValueOnce({
        after: "message-cursor-2",
        messages: [{ id: "message-1", message: "first" }],
      })
      .mockResolvedValueOnce({
        messages: [{ id: "message-2", message: "second" }],
      })
    mockToHistoricalMessage
      .mockReturnValueOnce({
        sourceId: "message-1",
        messageType: "incoming",
        contentType: "text",
        text: "first",
      })
      .mockReturnValueOnce({
        sourceId: "message-2",
        messageType: "incoming",
        contentType: "text",
        text: "second",
      })

    await coexistInstagramSync(syncData)

    expect(mockFetchConversationMessages).toHaveBeenCalledTimes(2)
    expect(mockFetchConversationMessages).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        conversationId: "ig-conversation-1",
        cursor: undefined,
      }),
    )
    expect(mockFetchConversationMessages).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        conversationId: "ig-conversation-1",
        cursor: "message-cursor-2",
      }),
    )
    expect(mockBulkImportMessages).toHaveBeenCalledTimes(2)
    expect(mockBulkImportMessages).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        messages: [expect.objectContaining({ sourceId: "message-1" })],
      }),
    )
    expect(mockBulkImportMessages).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        messages: [expect.objectContaining({ sourceId: "message-2" })],
      }),
    )
    expect(mockMarkSucceeded).toHaveBeenCalledWith({ runId: "run-ig-1" })
  })

  it("advances the AI marker by default (coexistAiReadsSyncedHistory off), carrying the newest inserted message id", async () => {
    // beforeEach already wires mockLoadContext with coexistAiReadsSyncedHistory: false.
    mockFetchConversationMessages.mockResolvedValue({
      messages: [{ id: "message-1", message: "hi" }],
    })
    mockToHistoricalMessage.mockReturnValue({
      sourceId: "message-1",
      messageType: "incoming",
      contentType: "text",
      text: "hi",
    })

    await coexistInstagramSync(syncData)

    expect(mockApplyCoexistActivityUpdates).toHaveBeenCalledWith(
      expect.any(Array),
      { workspaceId: "workspace-1" },
    )
    const [updates] = mockApplyCoexistActivityUpdates.mock.calls[0] as [
      Array<{ aiMarkerMessageId: string | null }>,
    ]
    expect(updates[0]?.aiMarkerMessageId).toBe("100000000000001")
  })

  it("passes a null aiMarkerMessageId when coexistAiReadsSyncedHistory is on (AI reads synced history)", async () => {
    mockLoadContext.mockResolvedValue({
      inbox: { id: "inbox-1" },
      workspaceId: "workspace-1",
      integration: { coexistAiReadsSyncedHistory: true },
    })
    mockFetchConversationMessages.mockResolvedValue({
      messages: [{ id: "message-1", message: "hi" }],
    })
    mockToHistoricalMessage.mockReturnValue({
      sourceId: "message-1",
      messageType: "incoming",
      contentType: "text",
      text: "hi",
    })

    await coexistInstagramSync(syncData)

    expect(mockApplyCoexistActivityUpdates).toHaveBeenCalledWith(
      expect.any(Array),
      { workspaceId: "workspace-1" },
    )
    const [updates] = mockApplyCoexistActivityUpdates.mock.calls[0] as [
      Array<{ aiMarkerMessageId: string | null }>,
    ]
    expect(updates[0]?.aiMarkerMessageId).toBeNull()
  })

  it("does not wipe the resume watermark when a page processes no conversation", async () => {
    // Resume from a prior watermark: the only conversation (updated 2026-08-01,
    // per the mocked getConversationUpdatedAt) is newer than the frontier, so it
    // is skipped by the resume guard and nothing is processed this page.
    mockClaimRun.mockResolvedValue({
      attempts: 1,
      currentPageNumber: 3,
      failedCount: 0,
      importedContactCount: 0,
      importedMessageCount: 0,
      lastSyncedAt: new Date("2026-07-01T00:00:00Z"),
      skippedCount: 0,
    })
    mockFindRunById.mockResolvedValue({
      failedCount: 0,
      importedMessageCount: 0,
      skippedCount: 0,
    })

    await coexistInstagramSync(syncData)

    // The whole page was skipped, so fetch was never called...
    expect(mockFetchConversationMessages).not.toHaveBeenCalled()
    // ...and progress must NOT persist a null watermark (which would erase the
    // prior watermark and force a full re-scan on the next continuation).
    expect(mockUpdateProgress).toHaveBeenCalled()
    for (const call of mockUpdateProgress.mock.calls) {
      expect(call[0].fields).not.toHaveProperty("lastSyncedAt", null)
      expect(call[0].fields.lastSyncedAt ?? undefined).not.toBeNull()
    }
  })

  it("advances the watermark after attachment inserts without eagerly enqueueing downloads", async () => {
    mockFetchConversationMessages.mockResolvedValue({
      messages: [{ id: "message-with-attachment", message: "photo" }],
    })
    mockToHistoricalMessage.mockReturnValue({
      sourceId: "message-with-attachment",
      messageType: "incoming",
      contentType: "image",
      text: "photo",
    })
    mockBulkImportMessages.mockResolvedValue({
      importedMessages: 1,
      insertedAttachmentIds: ["attachment-1"],
      newestIncomingMessageAt: new Date("2026-08-01T00:00:00Z"),
      newestMessageAt: new Date("2026-08-01T00:00:00Z"),
      oldestMessageAt: new Date("2026-08-01T00:00:00Z"),
      newestMessageId: "100000000000001",
      skippedMessages: 0,
    })

    await coexistInstagramSync(syncData)

    expect(mockQueueAddBulk).not.toHaveBeenCalled()
    expect(mockUpdateProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        fields: expect.objectContaining({
          lastSyncedAt: new Date("2026-08-01T00:00:00Z"),
        }),
      }),
    )
  })

  it("saves the contact's real name split into first/last from the user node", async () => {
    mockResolveContactProfile.mockResolvedValue({
      name: "Rock Phan",
      usageSignal: null,
    })
    mockFetchConversationMessages.mockResolvedValue({
      messages: [{ id: "message-1", message: "hi" }],
    })
    mockToHistoricalMessage.mockReturnValue({
      sourceId: "message-1",
      messageType: "incoming",
      contentType: "text",
      text: "hi",
    })

    await coexistInstagramSync(syncData)

    expect(mockResolveContactProfile).toHaveBeenCalledWith({
      context: expect.anything(),
      sourceId: "customer-1",
    })
    expect(mockBulkImportContacts).toHaveBeenCalledWith(
      expect.objectContaining({
        contacts: [
          expect.objectContaining({
            sourceId: "customer-1",
            firstName: "Rock",
            lastName: "Phan",
            displayName: "Rock Phan",
          }),
        ],
      }),
    )
  })

  it("routes a Facebook-linked Instagram integration to the Facebook adapter", async () => {
    mockFindIntegration.mockResolvedValue({
      channel: "instagram",
      type: "facebook",
    })
    // Fail fast after routing — enough to prove which adapter was selected.
    mockFbLoadContext.mockResolvedValue(null)

    await coexistInstagramSync(syncData)

    expect(mockFbLoadContext).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      integrationId: "integration-ig-1",
    })
    expect(mockLoadContext).not.toHaveBeenCalled()
  })

  it("routes a native Instagram integration to the native adapter", async () => {
    mockFindIntegration.mockResolvedValue({
      channel: "instagram",
      type: "instagram",
    })
    mockLoadContext.mockResolvedValue(null)

    await coexistInstagramSync(syncData)

    expect(mockLoadContext).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      integrationId: "integration-ig-1",
    })
    expect(mockFbLoadContext).not.toHaveBeenCalled()
  })

  it("fails the run when the integration cannot be resolved for routing", async () => {
    mockFindIntegration.mockResolvedValue(null)

    await coexistInstagramSync(syncData)

    expect(mockLoadContext).not.toHaveBeenCalled()
    expect(mockFbLoadContext).not.toHaveBeenCalled()
    expect(mockMarkFailed).toHaveBeenCalledWith(
      expect.objectContaining({ runId: "run-ig-1" }),
    )
  })

  describe("contact discovery over buffered pages", () => {
    const OLD = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000)
    const oldRow = (text: string, fromCustomer = true) => ({
      createdAt: OLD,
      text,
      fromCustomer,
      hasContent: true,
    })
    const pageOf = (count: number, text = "hello there") =>
      Array.from({ length: count }, (_, index) => ({
        id: `m-${index}`,
        row: oldRow(text),
      }))

    /** `pages` provider pages; the contact resolves only on the last one. */
    const serve = (pages: Array<Array<{ id: string; row: object }>>) => {
      pages.forEach((messages, index) => {
        mockFetchConversationMessages.mockResolvedValueOnce({
          messages,
          after: index < pages.length - 1 ? `cursor-${index + 1}` : undefined,
        })
      })
      for (let index = 0; index < pages.length - 1; index += 1) {
        mockResolveContact.mockReturnValueOnce(null)
      }
      mockToHistoricalMessage.mockReturnValue(null)
    }

    const enrichment = () =>
      mockBulkImportMessages.mock.calls.map(([call]) => call.contactEnrichment)

    it("reads a customer message older than the window, past the 100 newest, and passes only what it found", async () => {
      serve([
        [...pageOf(101), { id: "m-phone", row: oldRow("call 0912 345 678") }],
      ])

      await coexistInstagramSync(syncData)

      expect(enrichment()).toEqual([{ phoneNumber: "+84912345678" }])
    })

    it("feeds every buffered page once and in order, with the resolved peer", async () => {
      serve([pageOf(101), pageOf(2), pageOf(3)])

      await coexistInstagramSync(syncData)

      expect(mockToDiscoveryRow).toHaveBeenCalledTimes(101 + 2 + 3)
      expect(
        new Set(mockToDiscoveryRow.mock.calls.map(([call]) => call.peerId)),
      ).toEqual(new Set(["customer-1"]))
      expect(mockBulkImportMessages).toHaveBeenCalledOnce()
    })

    it("counts the page budget per provider page, not per flush: page 10 past the window is read", async () => {
      const pages = [pageOf(101), ...Array.from({ length: 9 }, () => pageOf(1))]
      pages[9] = [{ id: "m-late", row: oldRow("call 0912 345 678") }]
      serve(pages)

      await coexistInstagramSync(syncData)

      expect(enrichment()).toEqual([{ phoneNumber: "+84912345678" }])
    })

    it("counts the page budget per provider page, not per flush: page 11 past the window is not read", async () => {
      const pages = [
        pageOf(101),
        ...Array.from({ length: 10 }, () => pageOf(1)),
      ]
      pages[10] = [{ id: "m-late", row: oldRow("call 0912 345 678") }]
      serve(pages)

      await coexistInstagramSync(syncData)

      expect(enrichment()).toEqual([{}])
    })

    it("ignores messages not written by the contact", async () => {
      serve([
        [
          { id: "m-business", row: oldRow("Hotline 0901 234 568", false) },
          { id: "m-customer", row: oldRow("my mail buyer@example.com") },
        ],
      ])

      await coexistInstagramSync(syncData)

      expect(enrichment()).toEqual([{ email: "buyer@example.com" }])
    })

    it("keeps the discovery state across pages: a value is written once", async () => {
      mockFetchConversationMessages
        .mockResolvedValueOnce({
          messages: [{ id: "a", row: oldRow("call 0912 345 678") }],
          after: "cursor-2",
        })
        .mockResolvedValueOnce({
          messages: [{ id: "b", row: oldRow("again 0987 654 321") }],
        })
      mockToHistoricalMessage.mockReturnValue(null)

      await coexistInstagramSync(syncData)

      expect(enrichment()).toEqual([{ phoneNumber: "+84912345678" }, {}])
    })
  })
})
