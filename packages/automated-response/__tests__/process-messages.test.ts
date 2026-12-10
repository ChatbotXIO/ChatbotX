import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockDispatchReply,
  mockFindManyByIds,
  mockFindManyByRefs,
  mockGetAll,
  mockQueueClear,
  mockQueueGetAll,
} = vi.hoisted(() => ({
  mockDispatchReply: vi.fn(),
  mockFindManyByIds: vi.fn(),
  mockFindManyByRefs: vi.fn(),
  mockGetAll: vi.fn(),
  mockQueueClear: vi.fn(),
  mockQueueGetAll: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: vi.fn().mockResolvedValue({
    findManyByIds: mockFindManyByIds,
    findManyByRefs: mockFindManyByRefs,
  }),
  getSafeSinceTime: vi.fn().mockReturnValue(new Date(0)),
}))

vi.mock("@chatbotx.io/redis", () => ({
  simpleQueue: {
    clear: mockQueueClear,
    getAll: mockQueueGetAll,
  },
}))

vi.mock("../src/dispatch-reply", () => ({
  dispatchAutomatedResponseReply: mockDispatchReply,
}))

vi.mock("../src/utils", () => ({
  automatedResponseService: { getAll: mockGetAll },
}))

vi.mock("../src/lib/logger", () => ({
  logger: { debug: vi.fn(), warn: vi.fn() },
}))

const { processPendingMessages } = await import("../src/process-messages")

// Entries of either format may sit in the legacy key; the v2 key is empty.
const legacyKeyOnly = (entries: unknown[]) => (key: string) =>
  Promise.resolve(key.endsWith(":v2") ? [] : entries)

const conversation = { id: "conversation-1", workspaceId: "workspace-1" }
const T = "2026-12-04T10:00:00.000Z"
const row = (id: string, createdAt = T, text: string | null = id) => ({
  id,
  text,
  createdAt: new Date(createdAt),
  attachmentFileTypes: [],
})
const contactInbox = {
  id: "contact-inbox-1",
  lastMessageAt: new Date(),
}

describe("processPendingMessages", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockQueueClear.mockResolvedValue(undefined)
    mockQueueGetAll.mockImplementation(legacyKeyOnly(["101"]))
    mockFindManyByIds.mockResolvedValue([row("101", T, "price")])
    mockFindManyByRefs.mockResolvedValue([])
    mockGetAll.mockResolvedValue([{ id: "rule-1", type: "inbound" }])
  })

  test("returns handled when Keyword or Ref-link dispatch replies", async () => {
    mockDispatchReply.mockResolvedValue(true)

    await expect(
      processPendingMessages({
        contactInbox: contactInbox as never,
        conversation: conversation as never,
      }),
    ).resolves.toEqual({ status: "handled" })

    expect(mockDispatchReply).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: "101",
        text: "price",
        triggerType: "contact_message_in",
        startedByContactMessage: true,
      }),
    )
  })

  test("returns noMatch when eligible text has no matching rule", async () => {
    mockDispatchReply.mockResolvedValue(false)

    await expect(
      processPendingMessages({
        contactInbox: contactInbox as never,
        conversation: conversation as never,
      }),
    ).resolves.toEqual({ status: "noMatch" })
  })

  test("returns noEligibleMessage for an empty queue", async () => {
    mockQueueGetAll.mockImplementation(legacyKeyOnly([]))

    await expect(
      processPendingMessages({
        contactInbox: contactInbox as never,
        conversation: conversation as never,
      }),
    ).resolves.toEqual({ status: "noEligibleMessage" })

    expect(mockDispatchReply).not.toHaveBeenCalled()
  })

  test("does not dispatch attachment, postback, challenge, or quick-reply batches without text", async () => {
    mockFindManyByIds.mockResolvedValue([
      { ...row("101"), text: null, attachmentFileTypes: ["file"] },
      { ...row("102"), text: "" },
    ])

    await expect(
      processPendingMessages({
        contactInbox: contactInbox as never,
        conversation: conversation as never,
      }),
    ).resolves.toEqual({ status: "noEligibleMessage" })

    expect(mockDispatchReply).not.toHaveBeenCalled()
  })

  test("dispatches an image/video-only message with its attachment types", async () => {
    mockFindManyByIds.mockResolvedValue([
      { ...row("101"), text: null, attachmentFileTypes: ["image"] },
    ])
    mockDispatchReply.mockResolvedValue(true)

    await expect(
      processPendingMessages({
        contactInbox: contactInbox as never,
        conversation: conversation as never,
      }),
    ).resolves.toEqual({ status: "handled" })

    expect(mockDispatchReply).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: "101",
        text: "",
        attachmentFileTypes: ["image"],
      }),
    )
  })

  test("dispatches an audio-only message with its attachment types", async () => {
    mockFindManyByIds.mockResolvedValue([
      { ...row("101"), text: null, attachmentFileTypes: ["audio"] },
    ])
    mockDispatchReply.mockResolvedValue(true)

    await expect(
      processPendingMessages({
        contactInbox: contactInbox as never,
        conversation: conversation as never,
      }),
    ).resolves.toEqual({ status: "handled" })

    expect(mockDispatchReply).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: "101",
        text: "",
        attachmentFileTypes: ["audio"],
      }),
    )
  })
  describe("queue entry formats", () => {
    const run = () =>
      processPendingMessages({
        contactInbox: contactInbox as never,
        conversation: conversation as never,
      })
    const dispatchedIds = () =>
      mockDispatchReply.mock.calls.map(([arg]) => arg.messageId)

    test("legacy-only entries call findManyByIds exactly as before and never findManyByRefs", async () => {
      mockDispatchReply.mockResolvedValue(true)

      await run()

      expect(mockFindManyByIds).toHaveBeenCalledWith(
        ["101"],
        "contact-inbox-1",
        new Date(0),
        "workspace-1",
      )
      expect(mockFindManyByRefs).not.toHaveBeenCalled()
    })

    test("ref-only entries call findManyByRefs with the conversation scope and never findManyByIds", async () => {
      mockQueueGetAll.mockImplementation(
        legacyKeyOnly([{ id: "201", createdAt: T }]),
      )
      mockFindManyByRefs.mockResolvedValue([row("201")])
      mockDispatchReply.mockResolvedValue(true)

      await expect(run()).resolves.toEqual({ status: "handled" })

      expect(mockFindManyByRefs).toHaveBeenCalledWith({
        workspaceId: "workspace-1",
        conversationId: "conversation-1",
        contactInboxId: "contact-inbox-1",
        refs: [{ id: "201", createdAt: new Date(T) }],
      })
      expect(mockFindManyByIds).not.toHaveBeenCalled()
    })

    test("mixed entries call both and dispatch in Redis list order", async () => {
      mockQueueGetAll.mockImplementation(
        legacyKeyOnly(["101", { id: "201", createdAt: T }, "102"]),
      )
      // Repositories return rows in arbitrary order.
      mockFindManyByIds.mockResolvedValue([row("102"), row("101")])
      mockFindManyByRefs.mockResolvedValue([row("201")])
      mockDispatchReply.mockResolvedValue(false)

      await expect(run()).resolves.toEqual({ status: "noMatch" })

      expect(dispatchedIds()).toEqual(["101", "201", "102"])
    })

    test("a message queued more than once is dispatched once, at its earliest position", async () => {
      // 101 twice as a bare id, 102 as a ref and a bare id, 103 as a ref first
      // and a bare id later.
      mockQueueGetAll.mockImplementation(
        legacyKeyOnly([
          "101",
          { id: "103", createdAt: T },
          "102",
          "101",
          { id: "102", createdAt: T },
          "103",
        ]),
      )
      mockFindManyByIds.mockResolvedValue([row("103"), row("102"), row("101")])
      mockFindManyByRefs.mockResolvedValue([row("102"), row("103")])
      mockDispatchReply.mockResolvedValue(false)

      await run()

      expect(dispatchedIds()).toEqual(["101", "103", "102"])
    })

    test("reads the legacy and the v2 key, merges them legacy-first and clears both", async () => {
      mockQueueGetAll.mockImplementation((key: string) =>
        Promise.resolve(
          key.endsWith(":v2") ? [{ id: "201", createdAt: T }] : ["101"],
        ),
      )
      mockFindManyByIds.mockResolvedValue([row("101")])
      mockFindManyByRefs.mockResolvedValue([row("201")])
      mockDispatchReply.mockResolvedValue(false)

      await run()

      const base = "automated-response:conversation-1-contact-inbox-1:messages"
      expect(mockQueueGetAll.mock.calls.map(([key]) => key)).toEqual([
        base,
        `${base}:v2`,
      ])
      expect(dispatchedIds()).toEqual(["101", "201"])
      expect(mockQueueClear.mock.calls.map(([key]) => key)).toEqual([
        base,
        `${base}:v2`,
      ])
    })

    test("a non-empty queue of only invalid entries is an empty queue", async () => {
      mockQueueGetAll.mockImplementation(legacyKeyOnly(["abc", null]))

      await expect(run()).resolves.toEqual({ status: "noEligibleMessage" })

      expect(mockFindManyByIds).not.toHaveBeenCalled()
      expect(mockFindManyByRefs).not.toHaveBeenCalled()
    })

    test("findManyByRefs failing propagates and leaves the queue uncleared", async () => {
      mockQueueGetAll.mockImplementation(
        legacyKeyOnly([{ id: "201", createdAt: T }]),
      )
      mockFindManyByRefs.mockRejectedValue(new Error("shard down"))

      await expect(run()).rejects.toThrow("shard down")

      expect(mockQueueClear).not.toHaveBeenCalled()
      expect(mockDispatchReply).not.toHaveBeenCalled()
    })
  })
})
