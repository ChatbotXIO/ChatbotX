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
  workspaceFind: vi.fn(),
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
  workspaceService: { find: mocks.workspaceFind },
}))

vi.mock("@chatbotx.io/integration-zalo-personal", () => ({
  fetchZaloPersonalContacts: mocks.fetchContacts,
  toZaloPersonalIncomingMessage: mocks.toIncomingMessage,
}))

vi.mock("@chatbotx.io/integration-zalo-personal/runtime", () => {
  class PhoneSyncError extends Error {
    readonly reason: string

    constructor(reason: string, message: string) {
      super(message)
      this.reason = reason
    }
  }
  // Two chats per request keeps the grouping visible in a small test.
  return { PhoneSyncError, PHONE_SYNC_CONVERSATIONS_PER_REQUEST: 2 }
})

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

const {
  runZaloPersonalHistorySync,
  ZALO_HISTORY_WINDOW_MS,
  ZALO_HISTORY_STEPS,
} = await import("../src/zalo-personal/history-sync")
const { PhoneSyncError } = await import(
  "@chatbotx.io/integration-zalo-personal/runtime"
)

const NOW = Date.parse("2026-12-01T00:00:00Z")
const DAY = 24 * 60 * 60 * 1000
const target = { id: "zp-1", workspaceId: "ws-1" }

const message = (msgId: string, threadId: string, ts: number) => ({
  kind: "message" as const,
  msgId,
  threadId,
  fromSelf: false,
  senderName: null,
  ts,
  msgType: "webchat",
  content: `text ${msgId}`,
})

type Message = ReturnType<typeof message>
type Status = "requested" | "waiting_confirm" | "confirmed" | "receiving"

/** The phone: its chats, and each chat's messages by uid. */
const fakePhone = (
  chats: Record<string, Message[]>,
  options: { unresolved?: number } = {},
) => ({
  listConversations: vi.fn((input: { onStatus?: (status: Status) => void }) => {
    input.onStatus?.("requested")
    input.onStatus?.("waiting_confirm")
    input.onStatus?.("confirmed")
    return Promise.resolve({
      conversations: Object.keys(chats).map((uid, index) => ({
        globalId: `G-${uid}`,
        uid,
        lastTs: NOW - index,
      })),
      unresolved: options.unresolved ?? 0,
    })
  }),
  fetchMessages: vi.fn(
    async (input: {
      conversations: { uid: string }[]
      onMessages: (messages: Message[]) => Promise<void>
      onStatus?: (status: Status) => void
    }) => {
      input.onStatus?.("receiving")
      for (const conversation of input.conversations) {
        await input.onMessages(chats[conversation.uid] ?? [])
      }
    },
  ),
})

const claimedRun = (overrides: Record<string, unknown> = {}) => ({
  id: "run-1",
  claimToken: "token-1",
  attempts: 0,
  importedContactCount: 0,
  importedMessageCount: 0,
  skippedCount: 0,
  failedCount: 0,
  ...overrides,
})

const EXPECT = { status: "running", claimToken: "token-1" }

const drive = (
  phoneSync: ReturnType<typeof fakePhone>,
  isHeld: () => boolean = () => true,
) =>
  runZaloPersonalHistorySync({
    runId: "run-1",
    target,
    source: { phoneSync } as never,
    isHeld,
    now: () => NOW,
  })

const progressFields = () =>
  mocks.updateProgress.mock.calls.map(([input]) => input.fields)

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
    mocks.workspaceFind.mockResolvedValue({ targetCountry: "VN" })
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

  it("lists the phone's chats, then imports them in groups", async () => {
    const phone = fakePhone({
      u1: [message("m1", "u1", NOW - DAY)],
      u2: [message("m2", "u2", NOW - 2 * DAY)],
      u3: [message("m3", "u3", NOW - 3 * DAY)],
    })

    await drive(phone)

    expect(phone.listConversations).toHaveBeenCalledWith(
      expect.objectContaining({
        fromTs: NOW - ZALO_HISTORY_WINDOW_MS,
        toTs: NOW,
      }),
    )
    // Three chats, two per request.
    expect(
      phone.fetchMessages.mock.calls.map(([input]) =>
        input.conversations.map((c: { uid: string }) => c.uid),
      ),
    ).toEqual([["u1", "u2"], ["u3"]])
    expect(mocks.bulkImportMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "conv-u1",
        messages: [
          expect.objectContaining({
            sourceId: "m1",
            createdAt: new Date(NOW - DAY),
          }),
        ],
      }),
    )
    expect(progressFields()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ totalScan: 3, currentScan: 0 }),
        expect.objectContaining({ currentScan: 3 }),
        expect.objectContaining({ importedMessageCount: 3 }),
      ]),
    )
    expect(mocks.markSucceeded).toHaveBeenCalledWith({
      runId: "run-1",
      expect: EXPECT,
    })
  })

  it("records each phone step once, for the builder's status line", async () => {
    await drive(fakePhone({ u1: [message("m1", "u1", NOW - DAY)] }))

    const steps = progressFields()
      .map((fields) => fields.currentStep)
      .filter(Boolean)
    expect(steps).toEqual([
      ZALO_HISTORY_STEPS.requested,
      ZALO_HISTORY_STEPS.waitingConfirm,
      ZALO_HISTORY_STEPS.receiving,
    ])
  })

  it("skips messages older than the window and chats Zalo cannot name", async () => {
    const tooOld = NOW - ZALO_HISTORY_WINDOW_MS - DAY
    await drive(
      fakePhone(
        { u1: [message("m2", "u1", NOW - DAY), message("m1", "u1", tooOld)] },
        { unresolved: 2 },
      ),
    )

    expect(mocks.bulkImportMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [expect.objectContaining({ sourceId: "m2" })],
      }),
    )
    expect(progressFields()).toEqual(
      expect.arrayContaining([expect.objectContaining({ skippedCount: 3 })]),
    )
  })

  it("fails the run with the phone's reason when the user cancels", async () => {
    const phone = fakePhone({})
    phone.listConversations.mockRejectedValue(
      new PhoneSyncError("rejected", "Zalo phone sync: rejected"),
    )

    await drive(phone)

    expect(mocks.markFailed).toHaveBeenCalledWith({
      runId: "run-1",
      currentError: "phone:rejected",
      expect: EXPECT,
    })
    expect(mocks.resetForRetry).not.toHaveBeenCalled()
  })

  it("hands the run back when the listener moved", async () => {
    const phone = fakePhone({})
    phone.listConversations.mockRejectedValue(new Error("listener stopped"))

    await drive(phone)

    expect(mocks.resetForRetry).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: "run-1",
        currentError: "listener stopped",
        expect: EXPECT,
      }),
    )
    expect(mocks.markFailed).not.toHaveBeenCalled()
  })

  it("retries a failed write on our side instead of blaming the phone", async () => {
    const phone = fakePhone({})
    phone.listConversations.mockRejectedValue(
      new PhoneSyncError("local_error", "deadlock detected"),
    )

    await drive(phone)

    expect(mocks.resetForRetry).toHaveBeenCalledWith(
      expect.objectContaining({ currentError: "deadlock detected" }),
    )
    expect(mocks.markFailed).not.toHaveBeenCalled()
  })

  it("does not count a listener move as a spent attempt", async () => {
    vi.useFakeTimers()
    try {
      mocks.claimRun.mockResolvedValue(claimedRun({ attempts: 2 }))
      const phone = fakePhone({})
      phone.listConversations.mockImplementation(
        ({ signal }: { signal: AbortSignal }) =>
          new Promise((_, reject) => {
            signal.addEventListener("abort", () =>
              reject(new PhoneSyncError("aborted", "Zalo phone sync stopped")),
            )
          }),
      )

      const done = drive(phone, () => false)
      await vi.advanceTimersByTimeAsync(5000)
      await done

      expect(progressFields()).toEqual(
        expect.arrayContaining([expect.objectContaining({ attempts: 3 })]),
      )
      // The attempt this run took is handed back with it.
      expect(mocks.resetForRetry).toHaveBeenCalledWith(
        expect.objectContaining({ fields: { attempts: 2 } }),
      )
      expect(mocks.markFailed).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it("counts a real failure as a spent attempt", async () => {
    const phone = fakePhone({})
    phone.listConversations.mockRejectedValue(
      new PhoneSyncError("request_failed", "Zalo refused the sync request"),
    )

    await drive(phone)

    expect(mocks.resetForRetry).toHaveBeenCalledWith(
      expect.not.objectContaining({ fields: expect.anything() }),
    )
  })

  it("gives up after the attempts are spent", async () => {
    mocks.claimRun.mockResolvedValue(claimedRun({ attempts: 3 }))
    const phone = fakePhone({})

    await drive(phone)

    expect(phone.listConversations).not.toHaveBeenCalled()
    expect(mocks.markFailed).toHaveBeenCalled()
  })

  it("does nothing when another process won the claim", async () => {
    mocks.claimRun.mockResolvedValue(null)
    const phone = fakePhone({})

    await drive(phone)

    expect(phone.listConversations).not.toHaveBeenCalled()
    expect(mocks.updateProgress).not.toHaveBeenCalled()
  })

  it("fails the run when the sync was turned off before it started", async () => {
    mocks.findIntegration.mockResolvedValue({
      channel: "zaloPersonal",
      coexistEnabled: false,
    })
    const phone = fakePhone({})

    await drive(phone)

    expect(phone.listConversations).not.toHaveBeenCalled()
    expect(mocks.markFailed).toHaveBeenCalled()
  })

  it("stops quietly when the run was turned off mid-sync", async () => {
    mocks.updateProgress.mockResolvedValue(0)
    const phone = fakePhone({ u1: [message("m1", "u1", NOW - DAY)] })

    await drive(phone)

    expect(mocks.markSucceeded).not.toHaveBeenCalled()
    expect(mocks.markFailed).not.toHaveBeenCalled()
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

    await drive(
      fakePhone({
        u1: [message("m1", "u1", NOW - DAY)],
        u2: [message("m2", "u2", NOW - DAY)],
      }),
    )

    expect(mocks.markPartial).toHaveBeenCalledWith(
      expect.objectContaining({ currentError: "insert failed" }),
    )
  })

  it("names a contact from Zalo's profile, falling back to the uid", async () => {
    mocks.fetchContacts.mockRejectedValue(new Error("rate limited"))

    await drive(fakePhone({ u1: [message("m1", "u1", NOW - DAY)] }))

    expect(mocks.bulkImportContacts).toHaveBeenCalledWith(
      expect.objectContaining({ contacts: [{ sourceId: "u1" }] }),
    )
  })

  it("names a contact after the sender of its own message when the profile read fails", async () => {
    mocks.fetchContacts.mockRejectedValue(new Error("rate limited"))

    await drive(
      fakePhone({
        u1: [
          {
            ...message("m1", "u1", NOW - DAY),
            fromSelf: true,
            senderName: "Me",
          },
          { ...message("m2", "u1", NOW - DAY), senderName: "Lan" },
        ],
      }),
    )

    expect(mocks.bulkImportContacts).toHaveBeenCalledWith(
      expect.objectContaining({
        contacts: [{ sourceId: "u1", firstName: "Lan", displayName: "Lan" }],
      }),
    )
  })

  it("keeps the AI off the synced history by default", async () => {
    await drive(fakePhone({ u1: [message("m1", "u1", NOW - DAY)] }))

    expect(mocks.applyActivity).toHaveBeenCalledWith(
      [expect.objectContaining({ aiMarkerMessageId: "m-newest" })],
      { workspaceId: "ws-1" },
    )
  })

  describe("phone and email in the messages", () => {
    const text = (
      msgId: string,
      threadId: string,
      ts: number,
      content: string,
      fromSelf = false,
    ): Message => ({ ...message(msgId, threadId, ts), content, fromSelf })

    const enrichments = () =>
      mocks.bulkImportMessages.mock.calls.map(
        ([input]) => input.contactEnrichment,
      )

    it("takes the newest customer value of an unsorted batch", async () => {
      await drive(
        fakePhone({
          u1: [
            text("m1", "u1", NOW - 3 * DAY, "old 0987 654 321"),
            text("m3", "u1", NOW - DAY, "new 0912 345 678"),
            text("m2", "u1", NOW - 2 * DAY, "mid 0900 111 222"),
          ],
        }),
      )

      expect(enrichments()).toEqual([{ phoneNumber: "+84912345678" }])
    })

    it("breaks a tie on the same time by message id: the larger id is newer", async () => {
      await drive(
        fakePhone({
          u1: [
            text("100", "u1", NOW - DAY, "first 0987 654 321"),
            text("200", "u1", NOW - DAY, "second 0912 345 678"),
          ],
        }),
      )

      expect(enrichments()).toEqual([{ phoneNumber: "+84912345678" }])
    })

    it("ignores what the account owner wrote", async () => {
      await drive(
        fakePhone({
          u1: [text("m1", "u1", NOW - DAY, "Hotline 0901 234 568", true)],
        }),
      )

      expect(enrichments()).toEqual([{}])
    })

    it("keeps a found value across the batches of one chat and writes each field once", async () => {
      const batches = [
        [text("m2", "u1", NOW - DAY, "call 0912 345 678")],
        [text("m1", "u1", NOW - 2 * DAY, "again 0987 654 321 and a@b.co")],
      ]
      const phone = fakePhone({ u1: [] })
      phone.fetchMessages.mockImplementation(
        async (input: {
          onMessages: (messages: Message[]) => Promise<void>
        }) => {
          for (const batch of batches) {
            await input.onMessages(batch)
          }
        },
      )

      await drive(phone)

      expect(enrichments()).toEqual([
        { phoneNumber: "+84912345678" },
        { email: "a@b.co" },
      ])
    })

    it("reads a local number with the workspace country", async () => {
      mocks.workspaceFind.mockResolvedValue({ targetCountry: "US" })

      await drive(
        fakePhone({
          u1: [text("m1", "u1", NOW - DAY, "my number is (415) 555-2671")],
        }),
      )

      expect(enrichments()).toEqual([{ phoneNumber: "+14155552671" }])
    })

    it("does not move the state when the write failed", async () => {
      const batches = [
        [text("m2", "u1", NOW - DAY, "call 0912 345 678")],
        [text("m1", "u1", NOW - 2 * DAY, "call 0912 345 678")],
      ]
      const phone = fakePhone({ u1: [] })
      phone.fetchMessages.mockImplementation(
        async (input: {
          onMessages: (messages: Message[]) => Promise<void>
        }) => {
          for (const batch of batches) {
            await input.onMessages(batch)
          }
        },
      )
      mocks.bulkImportMessages.mockRejectedValueOnce(new Error("db down"))
      mocks.bulkImportMessages.mockImplementation(({ messages }) =>
        Promise.resolve({
          importedMessages: messages.length,
          skippedMessages: 0,
          insertedAttachmentIds: [],
        }),
      )

      await drive(phone)

      // The failed write did not mark the phone as found: the next batch writes it.
      expect(enrichments()).toEqual([
        { phoneNumber: "+84912345678" },
        { phoneNumber: "+84912345678" },
      ])
    })
  })
})
