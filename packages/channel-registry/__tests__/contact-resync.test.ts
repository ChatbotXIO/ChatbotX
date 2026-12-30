import { initialDiscoveryState } from "@chatbotx.io/business/contact-info-discovery"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  cooldownExists: vi.fn(),
  setCooldown: vi.fn(),
  listByContactId: vi.fn(),
  findIntegrationForCoexist: vi.fn(),
  findWorkspace: vi.fn(),
  invalidateCachedContact: vi.fn(),
  getIntegrationFromContactInbox: vi.fn(),
  applyCoexistActivityUpdates: vi.fn(),
  listMessengerConversations: vi.fn(),
  listInstagramConversations: vi.fn(),
  listInstagramFacebookConversations: vi.fn(),
  importMessengerConversation: vi.fn(),
  importInstagramMessagePage: vi.fn(),
  buildInstagramContext: vi.fn(),
  buildInstagramFacebookContext: vi.fn(),
  fetchInstagramMessages: vi.fn(),
  fetchInstagramFacebookMessages: vi.fn(),
  runExclusive: vi.fn(),
  toHistoricalMessage: vi.fn(),
  findConversation: vi.fn(),
  listForConversation: vi.fn(),
  queueMessageCreatedEvent: vi.fn(),
}))

class FakeSdkException extends Error {
  readonly httpStatusCode: number
  constructor(message: string, httpStatusCode = 400) {
    super(message)
    this.httpStatusCode = httpStatusCode
  }
}
class FakeChannelError extends Error {
  readonly code: string
  constructor(message: string, code: string) {
    super(message)
    this.code = code
  }
}
class FakeLockError extends Error {
  readonly key: string
  constructor(key: string) {
    super("lock busy")
    this.key = key
  }
}
class FakeChatbotXException extends Error {
  readonly code: string
  readonly httpStatusCode: number
  constructor(message: string, code = "systemError", httpStatusCode = 400) {
    super(message)
    this.code = code
    this.httpStatusCode = httpStatusCode
  }
}

vi.mock("@chatbotx.io/business", () => ({
  coexistService: {
    findIntegrationForCoexist: mocks.findIntegrationForCoexist,
  },
  contactInboxService: { listByContactId: mocks.listByContactId },
  contactService: { invalidateCachedContact: mocks.invalidateCachedContact },
  conversationService: { findBy: mocks.findConversation },
  messageService: { listForConversation: mocks.listForConversation },
  queueMessageCreatedEvent: mocks.queueMessageCreatedEvent,
  workspaceService: { find: mocks.findWorkspace },
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: FakeChatbotXException,
  conflictException: (message: string, code: string) =>
    new FakeChatbotXException(message, code, 409),
  notFoundException: (message: string) =>
    new FakeChatbotXException(message, "notFound", 404),
}))
vi.mock("@chatbotx.io/business/coexist/historical-message-import", () => ({
  applyCoexistActivityUpdates: mocks.applyCoexistActivityUpdates,
  createHistoricalIdFactory: () => () => "id",
}))
vi.mock("@chatbotx.io/redis", () => ({
  distributedLock: { runExclusive: mocks.runExclusive },
  distributedStore: {
    exists: mocks.cooldownExists,
    setNumber: mocks.setCooldown,
  },
  isLockAcquisitionError: (error: unknown, key: string) =>
    error instanceof FakeLockError && error.key === key,
}))
vi.mock("@chatbotx.io/sdk", () => ({
  ChannelError: FakeChannelError,
  SdkException: FakeSdkException,
}))
vi.mock("@chatbotx.io/integration-messenger/apis/sync", () => ({
  listConversations: mocks.listMessengerConversations,
}))
vi.mock("../src/logger", () => ({ logger: { warn: vi.fn() } }))
vi.mock("../src/registry", () => ({
  integrationService: {
    getIntegrationFromContactInbox: mocks.getIntegrationFromContactInbox,
  },
}))
vi.mock("../src/coexist/messenger-conversation-import", () => ({
  emptyTally: () => ({
    importedMessages: 0,
    skippedMessages: 0,
    activity: null,
  }),
  importMessengerConversation: mocks.importMessengerConversation,
}))
vi.mock("../src/coexist/instagram-message-import", () => ({
  importInstagramMessagePage: mocks.importInstagramMessagePage,
}))
vi.mock("../src/coexist/instagram-adapter", () => ({
  buildInstagramCoexistContext: mocks.buildInstagramContext,
  instagramCoexistAdapter: {
    listConversations: mocks.listInstagramConversations,
    fetchConversationMessages: mocks.fetchInstagramMessages,
    toHistoricalMessage: mocks.toHistoricalMessage,
  },
}))
vi.mock("../src/coexist/instagram-facebook-adapter", () => ({
  buildInstagramFacebookCoexistContext: mocks.buildInstagramFacebookContext,
  instagramFacebookCoexistAdapter: {
    listConversations: mocks.listInstagramFacebookConversations,
    fetchConversationMessages: mocks.fetchInstagramFacebookMessages,
    toHistoricalMessage: mocks.toHistoricalMessage,
  },
}))

const { resyncConversationMessages } = await import(
  "../src/coexist/contact-resync"
)

const WORKSPACE_ID = "11"
const conversation = { id: "21", contactId: "31" }
const messengerInbox = {
  id: "41",
  channel: "messenger",
  sourceId: "psid-1",
  contactId: "31",
}
const instagramInbox = {
  id: "42",
  channel: "instagram",
  sourceId: "igsid-1",
  contactId: "31",
}
const whatsappInbox = {
  id: "43",
  channel: "whatsapp",
  sourceId: "849",
  contactId: "31",
}
const messengerIntegration = {
  channel: "messenger",
  pageId: "page-1",
  auth: { tokens: { accessToken: "token" }, metadata: { version: "v23.0" } },
}
const NEWEST_STORED_AT = new Date("2026-12-08T04:52:47.000Z")
const activity = {
  contactInboxId: "41",
  conversationId: "21",
  newestMessageAt: NEWEST_STORED_AT,
}
const DAY_MS = 24 * 60 * 60 * 1000

const sync = (
  contactInboxId?: string,
  depth: "history" | "recent" = "history",
) =>
  resyncConversationMessages({
    workspaceId: WORKSPACE_ID,
    conversation,
    contactInboxId,
    depth,
  })

/** The importer adds each written page to the tally it was handed. */
const messengerWrites =
  (importedMessages: number, failure?: Error) =>
  (input: { tally: { importedMessages: number; activity: unknown } }) => {
    input.tally.importedMessages += importedMessages
    input.tally.activity = activity
    return failure ? Promise.reject(failure) : Promise.resolve(input.tally)
  }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.runExclusive.mockImplementation(({ fn }: { fn: () => unknown }) => fn())
  mocks.cooldownExists.mockResolvedValue(false)
  mocks.findWorkspace.mockResolvedValue({ targetCountry: "VN" })
  mocks.getIntegrationFromContactInbox.mockResolvedValue({ id: "51" })
  mocks.listByContactId.mockResolvedValue([messengerInbox])
  mocks.findIntegrationForCoexist.mockResolvedValue(messengerIntegration)
  mocks.listMessengerConversations.mockResolvedValue({ data: [{ id: "t_1" }] })
  mocks.importMessengerConversation.mockImplementation(messengerWrites(3))
  mocks.findConversation.mockResolvedValue({ id: "21", inboxId: "61" })
  mocks.listForConversation.mockResolvedValue({ data: [], nextCursor: null })
})

describe("resyncConversationMessages", () => {
  test("reads the contact's Messenger thread with the coexist importer", async () => {
    const result = await sync()

    expect(result).toEqual({ importedMessages: 3 })
    expect(mocks.findIntegrationForCoexist).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      integrationId: "51",
      channel: "messenger",
    })
    expect(mocks.listMessengerConversations).toHaveBeenCalledWith({
      pageId: "page-1",
      accessToken: "token",
      version: "v23.0",
      userId: "psid-1",
    })
    const input = mocks.importMessengerConversation.mock.calls[0][0]
    expect(input).toMatchObject({
      workspaceId: WORKSPACE_ID,
      conversationId: "t_1",
      link: { contactInboxId: "41", contactId: "31", conversationId: "21" },
      ceiling: null,
      defaultCountry: "VN",
      aiReadsSyncedHistory: true,
      maxPages: Number.POSITIVE_INFINITY,
    })
    expect(Date.now() - input.cutoff.getTime()).toBeGreaterThanOrEqual(
      90 * DAY_MS - 1000,
    )
    expect(Date.now() - input.cutoff.getTime()).toBeLessThan(90 * DAY_MS + 1000)
    expect(mocks.applyCoexistActivityUpdates).toHaveBeenCalledWith([activity], {
      workspaceId: WORKSPACE_ID,
    })
    expect(mocks.invalidateCachedContact).toHaveBeenCalledWith("31")
  })

  test("the recent read-back reads one day, one page", async () => {
    await sync(undefined, "recent")

    const input = mocks.importMessengerConversation.mock.calls[0][0]
    expect(input.maxPages).toBe(1)
    expect(Date.now() - input.cutoff.getTime()).toBeGreaterThanOrEqual(
      DAY_MS - 1000,
    )
    expect(Date.now() - input.cutoff.getTime()).toBeLessThan(DAY_MS + 1000)
  })

  test("stored messages are announced once each, oldest first, ending on the latest", async () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 8, 4, minute))
    const storedOld = { id: "m1", createdAt: at(1) }
    const storedNew = { id: "m2", createdAt: at(2) }
    const latest = { id: "m3", createdAt: at(9) }
    mocks.listForConversation
      .mockResolvedValueOnce({ data: [storedNew, storedOld], nextCursor: null })
      .mockResolvedValueOnce({ data: [latest, storedNew], nextCursor: null })

    await sync()

    expect(mocks.listForConversation).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      conversationId: "21",
      cursor: {
        createdAt: new Date(NEWEST_STORED_AT.getTime() + 1),
        id: "",
      },
      limit: 20,
    })
    expect(mocks.listForConversation).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      conversationId: "21",
      cursor: undefined,
      limit: 20,
    })
    expect(
      mocks.queueMessageCreatedEvent.mock.calls.map(([, message]) => message),
    ).toEqual([storedOld, storedNew, latest])
    expect(mocks.queueMessageCreatedEvent).toHaveBeenCalledWith(
      WORKSPACE_ID,
      latest,
      { id: "21", inboxId: "61" },
    )
  })

  test("nothing stored announces nothing, and a failed announcement keeps the result", async () => {
    mocks.importMessengerConversation.mockImplementation(messengerWrites(0))
    await sync()
    expect(mocks.listForConversation).not.toHaveBeenCalled()

    mocks.importMessengerConversation.mockImplementation(messengerWrites(2))
    mocks.findConversation.mockRejectedValue(new Error("db down"))
    await expect(sync()).resolves.toEqual({ importedMessages: 2 })
  })

  test("a contact without a Page thread reads nothing", async () => {
    mocks.listMessengerConversations.mockResolvedValue({ data: [] })

    await expect(sync()).resolves.toEqual({ importedMessages: 0 })
    expect(mocks.importMessengerConversation).not.toHaveBeenCalled()
    expect(mocks.applyCoexistActivityUpdates).toHaveBeenCalledWith([], {
      workspaceId: WORKSPACE_ID,
    })
  })

  test("refuses a contact inbox of another contact", async () => {
    await expect(sync("999")).rejects.toMatchObject({ code: "notFound" })
    expect(mocks.runExclusive).not.toHaveBeenCalled()
  })

  test("refuses a conversation with no Messenger or Instagram inbox", async () => {
    mocks.listByContactId.mockResolvedValue([whatsappInbox])

    await expect(sync()).rejects.toMatchObject({ httpStatusCode: 400 })
    expect(mocks.findIntegrationForCoexist).not.toHaveBeenCalled()
  })

  test("a contact inbox whose channel is no longer connected is skipped", async () => {
    const otherPageInbox = { ...messengerInbox, id: "44", sourceId: "psid-2" }
    mocks.listByContactId.mockResolvedValue([messengerInbox, otherPageInbox])
    mocks.getIntegrationFromContactInbox.mockRejectedValueOnce(
      new FakeChannelError("no auth", "integration_auth_missing"),
    )

    await expect(sync()).resolves.toEqual({ importedMessages: 3 })
    expect(mocks.runExclusive).toHaveBeenCalledTimes(1)
    expect(mocks.runExclusive.mock.calls[0][0].key).toBe("inbox-resync:44")
  })

  test("no connected channel left answers 404, and any other lookup failure is rethrown", async () => {
    mocks.getIntegrationFromContactInbox.mockRejectedValueOnce(
      new FakeChannelError("no auth", "integration_auth_missing"),
    )
    await expect(sync()).rejects.toMatchObject({
      message: "The channel of this conversation is no longer connected",
      httpStatusCode: 404,
    })
    expect(mocks.runExclusive).not.toHaveBeenCalled()
    expect(mocks.setCooldown).not.toHaveBeenCalled()

    mocks.findIntegrationForCoexist.mockResolvedValueOnce(null)
    await expect(sync()).rejects.toMatchObject({ httpStatusCode: 404 })

    const outage = new Error("db down")
    mocks.getIntegrationFromContactInbox.mockRejectedValueOnce(outage)
    await expect(sync()).rejects.toBe(outage)
  })

  test("syncs only the named contact inbox", async () => {
    mocks.listByContactId.mockResolvedValue([messengerInbox, instagramInbox])

    await sync("41")

    expect(mocks.runExclusive).toHaveBeenCalledTimes(1)
    expect(mocks.runExclusive.mock.calls[0][0].key).toBe("inbox-resync:41")
  })

  test("a Graph refusal answers 400 and still settles the pages written before it", async () => {
    mocks.importMessengerConversation.mockImplementation(
      messengerWrites(2, new FakeSdkException("(#10) Permission denied")),
    )

    await expect(sync()).rejects.toMatchObject({
      message: "(#10) Permission denied",
      httpStatusCode: 400,
    })
    expect(mocks.applyCoexistActivityUpdates).toHaveBeenCalledWith([activity], {
      workspaceId: WORKSPACE_ID,
    })
    expect(mocks.invalidateCachedContact).toHaveBeenCalledWith("31")
    // The pages stored before the refusal still reach open inboxes.
    expect(mocks.listForConversation).toHaveBeenCalledTimes(2)
  })

  test("a non-channel or retryable failure is rethrown unchanged", async () => {
    for (const failure of [
      new Error("db down"),
      new FakeSdkException("rate limited", 429),
    ]) {
      mocks.importMessengerConversation.mockRejectedValueOnce(failure)
      await expect(sync()).rejects.toBe(failure)
    }
  })

  test("a second sync of the same inbox is refused with 409", async () => {
    mocks.runExclusive.mockRejectedValue(new FakeLockError("inbox-resync:41"))

    await expect(sync()).rejects.toMatchObject({
      code: "messageSyncInProgress",
      httpStatusCode: 409,
    })
    expect(mocks.importMessengerConversation).not.toHaveBeenCalled()
  })

  test("a sync starts a one-minute cooldown for the inbox once it is done", async () => {
    await sync()

    expect(mocks.setCooldown).toHaveBeenCalledWith(
      "inbox-resync:cooldown:41",
      expect.any(Number),
      60,
    )
  })

  test("an inbox synced less than a minute ago answers at once with nothing imported", async () => {
    mocks.cooldownExists.mockResolvedValue(true)

    await expect(sync()).resolves.toEqual({ importedMessages: 0 })
    expect(mocks.cooldownExists).toHaveBeenCalledWith(
      "inbox-resync:cooldown:41",
    )
    expect(mocks.runExclusive).not.toHaveBeenCalled()
    expect(mocks.importMessengerConversation).not.toHaveBeenCalled()
  })

  test("a failed sync starts no cooldown, and the recent read-back ignores it", async () => {
    mocks.importMessengerConversation.mockRejectedValueOnce(
      new Error("db down"),
    )
    await expect(sync()).rejects.toThrow("db down")
    expect(mocks.setCooldown).not.toHaveBeenCalled()

    mocks.cooldownExists.mockResolvedValue(true)
    await sync(undefined, "recent")
    expect(mocks.cooldownExists).toHaveBeenCalledTimes(1)
    expect(mocks.importMessengerConversation).toHaveBeenCalledTimes(2)
    expect(mocks.setCooldown).not.toHaveBeenCalled()
  })

  test("a Messenger integration with broken auth answers 400", async () => {
    mocks.findIntegrationForCoexist.mockResolvedValue({
      ...messengerIntegration,
      auth: {},
    })

    await expect(sync()).rejects.toMatchObject({ httpStatusCode: 400 })
    expect(mocks.listMessengerConversations).not.toHaveBeenCalled()
  })

  describe("Instagram", () => {
    const page = (messages: number, after?: string) => ({
      messages: Array.from({ length: messages }, (_, i) => ({ id: `m${i}` })),
      after,
    })
    const written = (importedMessages: number, messagesRead: number) => ({
      messagesRead,
      importedMessages,
      skippedMessages: 0,
      activity: null,
      // Marks which write produced the state, so the next call can be checked.
      discovery: {
        contentRowsSeen: messagesRead,
        pastWindow: false,
        pagesPastWindow: 0,
        found: {},
      },
    })

    beforeEach(() => {
      mocks.listByContactId.mockResolvedValue([instagramInbox])
      mocks.buildInstagramContext.mockResolvedValue({
        igId: "ig-1",
        accessToken: "ig-token",
        version: "v23.0",
      })
      mocks.buildInstagramFacebookContext.mockResolvedValue({
        pageId: "page-9",
        accessToken: "page-token",
        version: "v23.0",
      })
      mocks.listInstagramConversations.mockResolvedValue({
        conversations: [{ id: "ig_t" }],
      })
      mocks.listInstagramFacebookConversations.mockResolvedValue({
        conversations: [{ id: "fb_t" }],
      })
      // Every message has content unless a test says otherwise.
      mocks.toHistoricalMessage.mockReturnValue({ sourceId: "m" })
    })

    test("an Instagram Login account lists the thread on its IG user", async () => {
      mocks.findIntegrationForCoexist.mockResolvedValue({
        channel: "instagram",
        type: "instagram",
      })
      mocks.fetchInstagramMessages.mockResolvedValue(page(2))
      mocks.importInstagramMessagePage.mockResolvedValue(written(2, 2))

      await expect(sync()).resolves.toEqual({ importedMessages: 2 })
      expect(mocks.listInstagramConversations).toHaveBeenCalledWith({
        context: { igId: "ig-1", accessToken: "ig-token", version: "v23.0" },
        userId: "igsid-1",
      })
      expect(mocks.fetchInstagramMessages.mock.calls[0][0]).toMatchObject({
        conversationId: "ig_t",
      })
      expect(mocks.importInstagramMessagePage.mock.calls[0][0]).toMatchObject({
        aiReadsSyncedHistory: true,
        totalSeen: 0,
        peerId: "igsid-1",
        discovery: initialDiscoveryState(),
        pages: [page(2).messages],
      })
      expect(mocks.listInstagramFacebookConversations).not.toHaveBeenCalled()
    })

    test("a Facebook-linked account lists the thread on its Page", async () => {
      mocks.findIntegrationForCoexist.mockResolvedValue({
        channel: "instagram",
        type: "facebook",
      })
      mocks.fetchInstagramFacebookMessages.mockResolvedValue(page(1))
      mocks.importInstagramMessagePage.mockResolvedValue(written(1, 1))

      await expect(sync()).resolves.toEqual({ importedMessages: 1 })
      expect(mocks.listInstagramFacebookConversations).toHaveBeenCalledWith({
        context: {
          pageId: "page-9",
          accessToken: "page-token",
          version: "v23.0",
        },
        userId: "igsid-1",
      })
      expect(mocks.listInstagramConversations).not.toHaveBeenCalled()
    })

    test("walks the pages and stops once a page past the newest 100 keeps nothing", async () => {
      mocks.findIntegrationForCoexist.mockResolvedValue({
        channel: "instagram",
        type: "instagram",
      })
      mocks.fetchInstagramMessages
        .mockResolvedValueOnce(page(60, "c1"))
        .mockResolvedValueOnce(page(60, "c2"))
        .mockResolvedValueOnce(page(60, "c3"))
      mocks.importInstagramMessagePage
        .mockResolvedValueOnce(written(60, 60))
        .mockResolvedValueOnce(written(40, 60))
        .mockResolvedValueOnce(written(0, 60))

      await expect(sync()).resolves.toEqual({ importedMessages: 100 })
      expect(mocks.fetchInstagramMessages).toHaveBeenCalledTimes(3)
      expect(
        mocks.importInstagramMessagePage.mock.calls.map(
          ([input]) => input.totalSeen,
        ),
      ).toEqual([0, 60, 120])
    })

    test("hands each write's discovery state to the next page, one provider page per write", async () => {
      mocks.findIntegrationForCoexist.mockResolvedValue({
        channel: "instagram",
        type: "instagram",
      })
      mocks.fetchInstagramMessages
        .mockResolvedValueOnce(page(60, "c1"))
        .mockResolvedValueOnce(page(30))
      mocks.importInstagramMessagePage
        .mockResolvedValueOnce(written(60, 60))
        .mockResolvedValueOnce(written(30, 30))

      await sync()

      const calls = mocks.importInstagramMessagePage.mock.calls.map(
        ([input]) => input,
      )
      expect(
        calls.map((input) => input.pages.map((p: unknown[]) => p.length)),
      ).toEqual([[60], [30]])
      expect(calls[1].discovery.contentRowsSeen).toBe(60)
    })

    test("a page of empty messages past the newest 100 does not end the walk", async () => {
      mocks.findIntegrationForCoexist.mockResolvedValue({
        channel: "instagram",
        type: "instagram",
      })
      mocks.fetchInstagramMessages
        .mockResolvedValueOnce(page(120, "c1"))
        .mockResolvedValueOnce(page(20, "c2"))
        .mockResolvedValueOnce(page(5))
      mocks.importInstagramMessagePage
        .mockResolvedValueOnce(written(120, 120))
        .mockResolvedValueOnce(written(0, 20))
        .mockResolvedValueOnce(written(5, 5))
      mocks.toHistoricalMessage.mockReturnValue(null)

      await expect(sync()).resolves.toEqual({ importedMessages: 125 })
      expect(mocks.fetchInstagramMessages).toHaveBeenCalledTimes(3)
    })

    test("the recent read-back reads the newest page only", async () => {
      mocks.findIntegrationForCoexist.mockResolvedValue({
        channel: "instagram",
        type: "instagram",
      })
      mocks.fetchInstagramMessages.mockResolvedValue(page(25, "c1"))
      mocks.importInstagramMessagePage.mockResolvedValue(written(2, 25))

      await expect(sync(undefined, "recent")).resolves.toEqual({
        importedMessages: 2,
      })
      expect(mocks.fetchInstagramMessages).toHaveBeenCalledOnce()
    })
  })
})
