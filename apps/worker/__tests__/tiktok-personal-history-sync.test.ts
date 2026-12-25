import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  applyActivity: vi.fn(),
  buildContext: vi.fn(),
  bulkImportContacts: vi.fn(),
  bulkImportMessages: vi.fn(),
  claimRun: vi.fn(),
  findInbox: vi.fn(),
  findIntegration: vi.fn(),
  findOrCreateConversation: vi.fn(),
  markFailed: vi.fn(),
  markPartial: vi.fn(),
  markSucceeded: vi.fn(),
  resetForRetry: vi.fn(),
  toIncomingMessage: vi.fn(),
  updateProgress: vi.fn(),
}))

class SessionError extends Error {}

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
  conversationService: { findOrCreate: mocks.findOrCreateConversation },
  inboxService: { find: mocks.findInbox },
}))

vi.mock("@chatbotx.io/integration-tiktok-personal", () => ({
  encodeConversationRef: (ref: {
    conversationId: string
    conversationShortId: string
  }) => `${ref.conversationShortId}|${ref.conversationId}`,
  isTiktokPersonalSessionError: (error: unknown) =>
    error instanceof SessionError,
  toTiktokPersonalIncomingMessage: mocks.toIncomingMessage,
}))

// The real paging code, against the fake TikTok below.
vi.mock(
  "@chatbotx.io/integration-tiktok-personal/runtime",
  () => import("../../../integrations/tiktok-personal/src/runtime/history"),
)

vi.mock("@chatbotx.io/integration-tiktok-personal/schema", () => ({
  tiktokPersonalAuthSchema: { parse: (value: unknown) => value },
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
  runTiktokPersonalHistorySync,
  TIKTOK_HISTORY_STEPS,
  TIKTOK_HISTORY_WINDOW_MS,
} = await import("../src/tiktok-personal/history-sync")

const OWN = "100"
const NOW = Date.parse("2026-12-01T00:00:00Z")
const DAY = 24 * 60 * 60 * 1000
const target = { id: "tp-1", workspaceId: "ws-1" }

const conversationId = (peer: string) => `0:1:${OWN}:${peer}`

const message = (peer: string, index: number, createdAt: number) => ({
  conversationId: conversationId(peer),
  conversationShortId: `7${peer}`,
  serverMessageId: `s-${peer}-${index}`,
  clientMessageId: "",
  index: String(index),
  type: 7,
  kind: "text",
  senderId: peer,
  isSelf: false,
  text: `hello ${index}`,
  image: null,
  sticker: null,
  reactions: [],
  content: null,
  createdAt,
  ext: {},
})

type Message = ReturnType<typeof message>

/** TikTok: the account's chats (one page) and each chat's messages. */
const fakeTiktok = (
  chats: Record<string, Message[]>,
  failing: { messagesOf?: Record<string, Error> } = {},
) => ({
  getConversations: vi.fn(async () => ({
    conversations: Object.keys(chats).map((peer) => ({
      conversationId: conversationId(peer),
      conversationShortId: `7${peer}`,
      participants: [OWN, peer],
      peerId: peer,
    })),
    messages: Object.values(chats).flatMap((list) => list.slice(0, 1)),
    cursor: "10",
    hasMore: false,
  })),
  getMessages: vi.fn((ref: { conversationId: string }) => {
    const peer = ref.conversationId.split(":").at(-1) as string
    const error = failing.messagesOf?.[peer]
    return error
      ? Promise.reject(error)
      : Promise.resolve({ messages: chats[peer] ?? [], hasMore: false })
  }),
  getUsers: vi.fn(async (uids: string[]) =>
    uids.map((uid) => ({
      uid,
      uniqueId: `user${uid}`,
      nickname: `Name ${uid}`,
      avatar: "",
      avatars: [],
    })),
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

const drive = (api: () => Promise<unknown>) =>
  runTiktokPersonalHistorySync({
    runId: "run-1",
    target,
    source: {
      api: api as Parameters<
        typeof runTiktokPersonalHistorySync
      >[0]["source"]["api"],
      pauseMs: 0,
    },
    isHeld: () => true,
    now: () => NOW,
  })

const progressFields = () =>
  mocks.updateProgress.mock.calls.map(
    (call) => (call[0] as { fields: Record<string, unknown> }).fields,
  )

beforeEach(() => {
  vi.clearAllMocks()
  mocks.claimRun.mockResolvedValue(claimedRun())
  mocks.findIntegration.mockResolvedValue({
    channel: "tiktokPersonal",
    coexistEnabled: true,
    coexistAiReadsSyncedHistory: false,
    inboxId: "inbox-1",
    auth: { tiktokUserId: OWN },
  })
  mocks.findInbox.mockResolvedValue({ id: "inbox-1" })
  mocks.buildContext.mockResolvedValue({})
  mocks.updateProgress.mockResolvedValue(1)
  mocks.toIncomingMessage.mockImplementation(
    (_ctx: unknown, payload: { serverMessageId: string }) => ({
      sourceId: payload.serverMessageId,
      contentType: "text",
      text: "x",
      attachments: [],
    }),
  )
  mocks.bulkImportContacts.mockImplementation(
    async (input: { contacts: { sourceId: string }[] }) => ({
      importedContacts: input.contacts.length,
      skippedContacts: 0,
      contactInboxIds: new Map(
        input.contacts.map((contact) => [
          contact.sourceId,
          {
            contactInboxId: `ci-${contact.sourceId}`,
            contactId: `c-${contact.sourceId}`,
            conversationId: `conv-${contact.sourceId}`,
          },
        ]),
      ),
    }),
  )
  mocks.bulkImportMessages.mockImplementation(
    async (input: { messages: unknown[] }) => ({
      importedMessages: input.messages.length,
      skippedMessages: 0,
      newestMessageId: "m-newest",
      newestMessageAt: new Date(NOW),
      oldestMessageAt: new Date(NOW),
      newestIncomingMessageAt: new Date(NOW),
      firstCustomerMessageAt: null,
    }),
  )
})

describe("runTiktokPersonalHistorySync", () => {
  it("imports each chat's messages in the window and links the conversation", async () => {
    const tiktok = fakeTiktok({
      "1": [message("1", 2, NOW - DAY), message("1", 1, NOW - 2 * DAY)],
      "2": [
        message("2", 2, NOW - DAY),
        message("2", 1, NOW - TIKTOK_HISTORY_WINDOW_MS - DAY),
      ],
    })

    await drive(async () => tiktok)

    expect(mocks.bulkImportContacts).toHaveBeenCalledTimes(1)
    expect(mocks.bulkImportContacts.mock.calls[0]?.[0]).toMatchObject({
      contacts: [
        { sourceId: "1", firstName: "Name 1", sourceUsername: "user1" },
        { sourceId: "2", firstName: "Name 2", sourceUsername: "user2" },
      ],
    })
    // A reply needs the conversation's TikTok ids on the DM.
    expect(mocks.findOrCreateConversation).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactId: "c-1",
      sourceId: null,
      channelConversationId: `71|${conversationId("1")}`,
    })
    const imported = mocks.bulkImportMessages.mock.calls.map(
      (call) => (call[0] as { messages: unknown[] }).messages.length,
    )
    expect(imported).toEqual([2, 1])
    expect(mocks.applyActivity).toHaveBeenCalled()
    expect(progressFields()).toContainEqual(
      expect.objectContaining({
        totalScan: 2,
        currentStep: TIKTOK_HISTORY_STEPS.receiving,
      }),
    )
    expect(progressFields().at(-1)).toMatchObject({
      currentScan: 2,
      importedContactCount: 2,
      importedMessageCount: 3,
    })
    expect(mocks.markSucceeded).toHaveBeenCalledWith({
      runId: "run-1",
      expect: EXPECT,
    })
  })

  it("ends partial when one chat fails and the others are written", async () => {
    const tiktok = fakeTiktok(
      {
        "1": [message("1", 1, NOW - DAY)],
        "2": [message("2", 1, NOW - DAY)],
      },
      { messagesOf: { "2": new Error("proxy blip") } },
    )

    await drive(async () => tiktok)

    expect(mocks.bulkImportMessages).toHaveBeenCalledTimes(1)
    expect(mocks.markPartial).toHaveBeenCalledWith({
      runId: "run-1",
      currentError: "proxy blip",
      expect: EXPECT,
    })
  })

  it("fails the run when TikTok refuses the login", async () => {
    await drive(() => Promise.reject(new SessionError("expired")))
    expect(mocks.markFailed).toHaveBeenCalledWith({
      runId: "run-1",
      currentError: "session_expired",
      expect: EXPECT,
    })
    expect(mocks.resetForRetry).not.toHaveBeenCalled()
  })

  it("fails the run when the login dies mid-way", async () => {
    const tiktok = fakeTiktok(
      { "1": [message("1", 1, NOW - DAY)] },
      { messagesOf: { "1": new SessionError("expired") } },
    )
    await drive(async () => tiktok)
    expect(mocks.markFailed).toHaveBeenCalledWith(
      expect.objectContaining({ currentError: "session_expired" }),
    )
  })

  it("hands the run back for a retry on any other error", async () => {
    await drive(() => Promise.reject(new Error("network down")))
    expect(mocks.resetForRetry).toHaveBeenCalledWith({
      runId: "run-1",
      currentError: "network down",
      expect: EXPECT,
    })
  })

  it("stops writing once the run was turned off", async () => {
    const tiktok = fakeTiktok({
      "1": [message("1", 1, NOW - DAY)],
      "2": [message("2", 1, NOW - DAY)],
    })
    // The first write (attempts) is kept, then the run is gone.
    mocks.updateProgress.mockResolvedValueOnce(1).mockResolvedValue(0)

    await drive(async () => tiktok)

    expect(mocks.bulkImportMessages).not.toHaveBeenCalled()
    expect(mocks.markSucceeded).not.toHaveBeenCalled()
    expect(mocks.markFailed).not.toHaveBeenCalled()
    expect(mocks.resetForRetry).not.toHaveBeenCalled()
  })

  it("stops importing the rest of a chat once the run is turned off after a page", async () => {
    const tiktok = fakeTiktok({ "1": [] })
    const pages = [30, 20, 10].map((index) => [message("1", index, NOW - DAY)])
    tiktok.getMessages.mockImplementation(
      (_ref: unknown, options: { before?: string }) => {
        const at = options.before
          ? pages.findIndex((page) => page[0].index === options.before) + 1
          : 0
        return Promise.resolve({
          messages: pages[at],
          hasMore: at < pages.length - 1,
        })
      },
    )
    // The user turns the sync off right after the first page was written.
    let turnedOff = false
    mocks.updateProgress.mockImplementation(async () => (turnedOff ? 0 : 1))
    mocks.bulkImportMessages.mockImplementation(
      (input: { messages: unknown[] }) => {
        turnedOff = true
        return Promise.resolve({
          importedMessages: input.messages.length,
          skippedMessages: 0,
          newestMessageId: "m-newest",
          newestMessageAt: new Date(NOW),
          oldestMessageAt: new Date(NOW),
          newestIncomingMessageAt: new Date(NOW),
          firstCustomerMessageAt: null,
        })
      },
    )

    await drive(async () => tiktok)

    expect(mocks.bulkImportMessages).toHaveBeenCalledTimes(1)
    expect(tiktok.getMessages).toHaveBeenCalledTimes(2)
    expect(mocks.markSucceeded).not.toHaveBeenCalled()
    expect(mocks.resetForRetry).not.toHaveBeenCalled()
  })

  it("gives up after the last attempt", async () => {
    mocks.claimRun.mockResolvedValue(claimedRun({ attempts: 3 }))
    const api = vi.fn()
    await drive(api)
    expect(api).not.toHaveBeenCalled()
    expect(mocks.markFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        currentError: "TikTok history sync gave up after several attempts",
      }),
    )
  })

  it("fails when old message sync was turned off meanwhile", async () => {
    mocks.findIntegration.mockResolvedValue({
      channel: "tiktokPersonal",
      coexistEnabled: false,
    })
    await drive(vi.fn())
    expect(mocks.markFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        currentError:
          "TikTok personal account not found or old message sync off",
      }),
    )
  })
})
