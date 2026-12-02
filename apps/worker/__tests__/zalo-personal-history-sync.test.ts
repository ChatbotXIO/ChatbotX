import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  applyActivity: vi.fn(),
  buildContext: vi.fn(),
  bulkImportContacts: vi.fn(),
  bulkImportMessages: vi.fn(),
  claimRun: vi.fn(),
  fetchContacts: vi.fn(),
  findInbox: vi.fn(),
  findIntegration: vi.fn(),
  markFailed: vi.fn(),
  markPartial: vi.fn(),
  markSucceeded: vi.fn(),
  resetForRetry: vi.fn(),
  toIncomingMessage: vi.fn(),
  updateProgress: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  buildContext: mocks.buildContext,
  coexistService: {
    claimRunWithNewToken: mocks.claimRun,
    findIntegrationForCoexist: mocks.findIntegration,
    markFailed: mocks.markFailed,
    markPartial: mocks.markPartial,
    markSucceeded: mocks.markSucceeded,
    resetForRetry: mocks.resetForRetry,
    updateProgress: mocks.updateProgress,
  },
  inboxService: { find: mocks.findInbox },
}))

vi.mock("@chatbotx.io/integration-zalo-personal", () => ({
  fetchZaloPersonalContacts: mocks.fetchContacts,
  toZaloPersonalIncomingMessage: mocks.toIncomingMessage,
}))

vi.mock("@chatbotx.io/integration-zalo-personal/schema", () => ({
  zaloPersonalAuthSchema: { parse: (value: unknown) => value },
}))

vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))

vi.mock("../src/integration/handlers/coexist/bulk-historical-import", () => ({
  applyCoexistActivityUpdates: mocks.applyActivity,
  bulkImportContacts: mocks.bulkImportContacts,
  bulkImportMessages: mocks.bulkImportMessages,
  createHistoricalIdFactory: vi.fn(() => () => "historical-id"),
}))

const { runZaloPersonalHistorySync, ZALO_HISTORY_WINDOW_MS } = await import(
  "../src/zalo-personal/history-sync"
)

const NOW = Date.parse("2026-12-01T00:00:00Z")
const DAY = 24 * 60 * 60 * 1000
const target = { id: "zp-1", workspaceId: "ws-1" }

const message = (
  msgId: string,
  threadId: string,
  ts: number,
  extra: Record<string, unknown> = {},
) => ({
  kind: "message" as const,
  msgId,
  threadId,
  fromSelf: false,
  senderName: `Name ${threadId}`,
  ts,
  msgType: "webchat",
  content: `text ${msgId}`,
  ...extra,
})

const page = (messages: ReturnType<typeof message>[], rawCount?: number) => {
  const oldest = messages.reduce<{ msgId: string; ts: number } | null>(
    (current, item) =>
      !current || item.ts < current.ts
        ? { msgId: item.msgId, ts: item.ts }
        : current,
    null,
  )
  return { messages, rawCount: rawCount ?? messages.length, oldest }
}

const claimedRun = (overrides: Record<string, unknown> = {}) => ({
  id: "run-1",
  claimToken: "token-1",
  currentPageNumber: 0,
  importedContactCount: 0,
  importedMessageCount: 0,
  skippedCount: 0,
  failedCount: 0,
  resumeCursor: null,
  ...overrides,
})

const drive = (
  requestHistory: (lastId: string | null) => Promise<unknown>,
  isHeld: () => boolean = () => true,
) =>
  runZaloPersonalHistorySync({
    runId: "run-1",
    target,
    source: { requestHistory } as never,
    isHeld,
    now: () => NOW,
    pause: () => Promise.resolve(),
  })

describe("runZaloPersonalHistorySync", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.claimRun.mockResolvedValue(claimedRun())
    mocks.findIntegration.mockResolvedValue({
      channel: "zaloPersonal",
      coexistEnabled: true,
      coexistAiReadsSyncedHistory: false,
      inboxId: "inbox-1",
      auth: { zaloUserId: "me" },
    })
    mocks.findInbox.mockResolvedValue({ id: "inbox-1" })
    mocks.buildContext.mockResolvedValue({ uploader: {} })
    mocks.fetchContacts.mockImplementation((_auth, uids: string[]) =>
      Promise.resolve(
        new Map(
          uids.map((uid) => [uid, { sourceId: uid, firstName: `Zalo ${uid}` }]),
        ),
      ),
    )
    mocks.bulkImportContacts.mockImplementation(({ contacts }) =>
      Promise.resolve({
        importedContacts: contacts.length,
        skippedContacts: 0,
        contactInboxIds: new Map(
          contacts.map((contact: { sourceId: string }) => [
            contact.sourceId,
            {
              contactInboxId: `ci-${contact.sourceId}`,
              contactId: `c-${contact.sourceId}`,
              conversationId: `conv-${contact.sourceId}`,
            },
          ]),
        ),
        newContactInboxIds: new Map(),
      }),
    )
    mocks.toIncomingMessage.mockImplementation((_ctx, payload) => ({
      sourceId: payload.msgId,
      contentType: "text",
      text: payload.content,
    }))
    mocks.bulkImportMessages.mockImplementation(({ messages }) =>
      Promise.resolve({
        importedMessages: messages.length,
        skippedMessages: 0,
        insertedAttachmentIds: [],
        newestMessageAt: new Date(NOW),
        oldestMessageAt: new Date(NOW),
        newestIncomingMessageAt: new Date(NOW),
        newestMessageId: "m-newest",
      }),
    )
    mocks.updateProgress.mockResolvedValue(1)
  })

  it("pages back with the oldest message id until Zalo has no more", async () => {
    const requestHistory = vi
      .fn()
      .mockResolvedValueOnce(
        page([
          message("m3", "u1", NOW - DAY),
          message("m2", "u2", NOW - 2 * DAY),
        ]),
      )
      .mockResolvedValueOnce(page([message("m1", "u1", NOW - 3 * DAY)]))
      .mockResolvedValueOnce(page([]))

    await drive(requestHistory)

    expect(requestHistory.mock.calls.map(([lastId]) => lastId)).toEqual([
      null,
      "m2",
      "m1",
    ])
    // One contact per chat, written once per page.
    expect(mocks.bulkImportContacts).toHaveBeenCalledTimes(2)
    expect(mocks.bulkImportMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "conv-u1",
        messages: [
          expect.objectContaining({
            sourceId: "m3",
            createdAt: new Date(NOW - DAY),
          }),
        ],
      }),
    )
    expect(mocks.updateProgress).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fields: expect.objectContaining({
          resumeCursor: "m1",
          importedMessageCount: 3,
          currentPageNumber: 2,
        }),
        expect: { status: "running", claimToken: "token-1" },
      }),
    )
    expect(mocks.markSucceeded).toHaveBeenCalledWith({
      runId: "run-1",
      expect: { status: "running", claimToken: "token-1" },
    })
  })

  it("stops at the 90-day window and skips what is older", async () => {
    const tooOld = NOW - ZALO_HISTORY_WINDOW_MS - DAY
    const requestHistory = vi
      .fn()
      .mockResolvedValueOnce(
        page([message("m2", "u1", NOW - DAY), message("m1", "u1", tooOld)]),
      )

    await drive(requestHistory)

    expect(requestHistory).toHaveBeenCalledTimes(1)
    expect(mocks.bulkImportMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [expect.objectContaining({ sourceId: "m2" })],
      }),
    )
    expect(mocks.updateProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        fields: expect.objectContaining({ skippedCount: 1 }),
      }),
    )
    expect(mocks.markSucceeded).toHaveBeenCalled()
  })

  it("stops when Zalo answers the same page again", async () => {
    const same = page([message("m1", "u1", NOW - DAY)])
    const requestHistory = vi.fn().mockResolvedValue(same)

    await drive(requestHistory)

    expect(requestHistory).toHaveBeenCalledTimes(2)
    expect(mocks.markSucceeded).toHaveBeenCalled()
  })

  it("resumes from the stored cursor and totals", async () => {
    mocks.claimRun.mockResolvedValue(
      claimedRun({
        resumeCursor: "m9",
        currentPageNumber: 4,
        importedMessageCount: 40,
      }),
    )
    const requestHistory = vi.fn().mockResolvedValueOnce(page([]))

    await drive(requestHistory)

    expect(requestHistory).toHaveBeenCalledWith("m9")
    expect(mocks.markSucceeded).toHaveBeenCalled()
  })

  it("hands the run back, cursor kept, when Zalo does not answer", async () => {
    const requestHistory = vi
      .fn()
      .mockRejectedValue(new Error("Zalo did not answer"))

    await drive(requestHistory)

    expect(mocks.resetForRetry).toHaveBeenCalledWith({
      runId: "run-1",
      currentError: "Zalo did not answer",
      expect: { status: "running", claimToken: "token-1" },
    })
    expect(mocks.markSucceeded).not.toHaveBeenCalled()
    expect(mocks.markFailed).not.toHaveBeenCalled()
  })

  it("hands the run back when this process no longer holds the account", async () => {
    const requestHistory = vi.fn()

    await drive(requestHistory, () => false)

    expect(requestHistory).not.toHaveBeenCalled()
    expect(mocks.resetForRetry).toHaveBeenCalled()
  })

  it("does nothing when another process won the claim", async () => {
    mocks.claimRun.mockResolvedValue(null)
    const requestHistory = vi.fn()

    await drive(requestHistory)

    expect(requestHistory).not.toHaveBeenCalled()
    expect(mocks.updateProgress).not.toHaveBeenCalled()
  })

  it("fails the run when the sync was turned off before it started", async () => {
    mocks.findIntegration.mockResolvedValue({
      channel: "zaloPersonal",
      coexistEnabled: false,
    })
    const requestHistory = vi.fn()

    await drive(requestHistory)

    expect(requestHistory).not.toHaveBeenCalled()
    expect(mocks.markFailed).toHaveBeenCalled()
  })

  it("stops quietly when the run was turned off mid-sync", async () => {
    mocks.updateProgress.mockResolvedValue(0)
    const requestHistory = vi
      .fn()
      .mockResolvedValue(page([message("m1", "u1", NOW - DAY)]))

    await drive(requestHistory)

    expect(requestHistory).toHaveBeenCalledTimes(1)
    expect(mocks.markSucceeded).not.toHaveBeenCalled()
  })

  it("marks the run partial when one chat fails and others import", async () => {
    mocks.bulkImportMessages
      .mockRejectedValueOnce(new Error("insert failed"))
      .mockResolvedValue({
        importedMessages: 1,
        skippedMessages: 0,
        insertedAttachmentIds: [],
        newestMessageAt: null,
        oldestMessageAt: null,
        newestIncomingMessageAt: null,
        newestMessageId: null,
      })
    const requestHistory = vi
      .fn()
      .mockResolvedValueOnce(
        page([
          message("m2", "u1", NOW - DAY),
          message("m1", "u2", NOW - 2 * DAY),
        ]),
      )
      .mockResolvedValueOnce(page([]))

    await drive(requestHistory)

    expect(mocks.markPartial).toHaveBeenCalledWith(
      expect.objectContaining({ currentError: "insert failed" }),
    )
  })

  it("names a contact from their messages when Zalo returns no profile", async () => {
    mocks.fetchContacts.mockRejectedValue(new Error("rate limited"))
    const requestHistory = vi
      .fn()
      .mockResolvedValueOnce(page([message("m1", "u1", NOW - DAY)]))
      .mockResolvedValueOnce(page([]))

    await drive(requestHistory)

    expect(mocks.bulkImportContacts).toHaveBeenCalledWith(
      expect.objectContaining({
        contacts: [{ sourceId: "u1", firstName: "Name u1" }],
      }),
    )
  })

  it("keeps the AI off the synced history by default", async () => {
    const requestHistory = vi
      .fn()
      .mockResolvedValueOnce(page([message("m1", "u1", NOW - DAY)]))
      .mockResolvedValueOnce(page([]))

    await drive(requestHistory)

    expect(mocks.applyActivity).toHaveBeenCalledWith(
      [expect.objectContaining({ aiMarkerMessageId: "m-newest" })],
      { workspaceId: "ws-1" },
    )
  })
})
