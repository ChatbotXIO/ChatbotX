import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockDispatchReply,
  mockFindManyByIds,
  mockFindManyByRefs,
  mockGetAll,
  mockQueueGetAll,
  mockQueueRemove,
} = vi.hoisted(() => ({
  mockDispatchReply: vi.fn(),
  mockFindManyByIds: vi.fn(),
  mockFindManyByRefs: vi.fn(),
  mockGetAll: vi.fn(),
  mockQueueGetAll: vi.fn(),
  mockQueueRemove: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: vi.fn().mockResolvedValue({
    findManyByIds: mockFindManyByIds,
    findManyByRefs: mockFindManyByRefs,
  }),
  getSafeSinceTime: vi.fn().mockReturnValue(new Date(0)),
}))

// The `:taken` hash: message id → trigger id of the job that read it.
const taken = new Map<string, Record<string, string>>()

vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: {
    hgetJson: (key: string) => Promise.resolve(taken.get(key) ?? null),
    merge: (key: string, value: Record<string, string>) => {
      taken.set(key, { ...taken.get(key), ...value })
      return Promise.resolve()
    },
  },
  simpleQueue: {
    getAll: mockQueueGetAll,
    remove: mockQueueRemove,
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

const { claimQueuedMessagesForReply, processPendingMessages } = await import(
  "../src/process-messages"
)

const legacyKey = "automated-response:conversation-1-contact-inbox-1:messages"
const refKey = `${legacyKey}:v2`
const takenKey = `${legacyKey}:taken`

// A Redis list per key: getAll reads it, remove drops one occurrence of each value.
const lists = new Map<string, unknown[]>()
const seedQueue = (legacy: unknown[], v2: unknown[] = []) => {
  lists.set(legacyKey, legacy)
  lists.set(refKey, v2)
}

/** The job's trigger: the latest queued message, as `enqueueMessage` queues it. */
const latestQueuedId = (): string => {
  const entry = [
    ...(lists.get(legacyKey) ?? []),
    ...(lists.get(refKey) ?? []),
  ].at(-1)
  if (typeof entry === "string") {
    return entry
  }
  return (entry as { id?: string } | undefined)?.id ?? "not-queued"
}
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
    taken.clear()
    mockQueueGetAll.mockImplementation((key: string) =>
      Promise.resolve([...(lists.get(key) ?? [])]),
    )
    mockQueueRemove.mockImplementation((key: string, values: unknown[]) => {
      const list = [...(lists.get(key) ?? [])]
      for (const value of values) {
        const at = list.findIndex(
          (entry) => JSON.stringify(entry) === JSON.stringify(value),
        )
        if (at >= 0) {
          list.splice(at, 1)
        }
      }
      lists.set(key, list)
      return Promise.resolve()
    })
    seedQueue(["101"])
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
        triggerMessageId: latestQueuedId(),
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
        triggerMessageId: latestQueuedId(),
      }),
    ).resolves.toEqual({ status: "noMatch" })
  })

  describe("a trigger no longer queued", () => {
    const runFor = (triggerMessageId: string) =>
      processPendingMessages({
        contactInbox: contactInbox as never,
        conversation: conversation as never,
        triggerMessageId,
      })

    test("stops when another job took it, leaving later entries to their own jobs", async () => {
      taken.set(takenKey, { "100": "099" })
      seedQueue(["102"])

      await expect(runFor("100")).resolves.toEqual({
        status: "takenByAnotherJob",
      })

      expect(mockDispatchReply).not.toHaveBeenCalled()
      expect(mockQueueRemove).not.toHaveBeenCalled()
      expect(lists.get(legacyKey)).toEqual(["102"])
    })

    test("goes on without a record (its own earlier attempt took it, an older worker cleared it, or it expired)", async () => {
      seedQueue([])

      await expect(runFor("100")).resolves.toEqual({
        status: "noEligibleMessage",
      })
      expect(mockDispatchReply).not.toHaveBeenCalled()
    })
  })

  test("a one-message batch writes no record", async () => {
    mockDispatchReply.mockResolvedValue(true)

    await processPendingMessages({
      contactInbox: contactInbox as never,
      conversation: conversation as never,
      triggerMessageId: "101",
    })

    expect(taken.size).toBe(0)
  })

  test("records the other messages of the batch, not the trigger, before removing them", async () => {
    seedQueue(["101"], [{ id: "201", createdAt: T }])
    mockFindManyByIds.mockResolvedValue([row("101")])
    mockFindManyByRefs.mockResolvedValue([row("201")])
    mockQueueRemove.mockImplementationOnce(() => {
      // Already on record when the first entry is removed.
      expect(taken.get(takenKey)).toEqual({ "101": "201" })
      return Promise.resolve()
    })
    mockDispatchReply.mockResolvedValue(true)

    await processPendingMessages({
      contactInbox: contactInbox as never,
      conversation: conversation as never,
      triggerMessageId: "201",
    })

    expect(mockQueueRemove).toHaveBeenCalledTimes(2)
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
        triggerMessageId: latestQueuedId(),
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
        triggerMessageId: latestQueuedId(),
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
        triggerMessageId: latestQueuedId(),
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
        triggerMessageId: latestQueuedId(),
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
      seedQueue([{ id: "201", createdAt: T }])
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
      seedQueue(["101", { id: "201", createdAt: T }, "102"])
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
      seedQueue([
        "101",
        { id: "103", createdAt: T },
        "102",
        "101",
        { id: "102", createdAt: T },
        "103",
      ])
      mockFindManyByIds.mockResolvedValue([row("103"), row("102"), row("101")])
      mockFindManyByRefs.mockResolvedValue([row("102"), row("103")])
      mockDispatchReply.mockResolvedValue(false)

      await run()

      expect(dispatchedIds()).toEqual(["101", "103", "102"])
    })

    test("reads the legacy and the v2 key and merges them legacy-first", async () => {
      seedQueue(["101"], [{ id: "201", createdAt: T }])
      mockFindManyByIds.mockResolvedValue([row("101")])
      mockFindManyByRefs.mockResolvedValue([row("201")])
      mockDispatchReply.mockResolvedValue(false)

      await run()

      expect(dispatchedIds()).toEqual(["101", "201"])
      expect(lists.get(legacyKey)).toEqual([])
      expect(lists.get(refKey)).toEqual([])
    })

    test("an entry pushed after the snapshot stays for the next job", async () => {
      seedQueue(["101"], [{ id: "201", createdAt: T }])
      mockFindManyByIds.mockResolvedValue([row("101")])
      mockFindManyByRefs.mockResolvedValue([row("201")])
      // A message arrives on the v2 key while the first one is dispatched.
      mockDispatchReply.mockImplementationOnce(() => {
        lists.get(refKey)?.push({ id: "301", createdAt: T })
        return Promise.resolve(false)
      })
      mockDispatchReply.mockResolvedValue(false)

      await run()

      expect(mockQueueRemove).toHaveBeenCalledWith(legacyKey, ["101"])
      expect(mockQueueRemove).toHaveBeenCalledWith(refKey, [
        { id: "201", createdAt: T },
      ])
      expect(lists.get(refKey)).toEqual([{ id: "301", createdAt: T }])
    })

    test("an entry another job already removed does not make this job remove an unread one", async () => {
      seedQueue(["101"])
      // A job running alongside drains "101"; then "102" arrives.
      mockDispatchReply.mockImplementationOnce(() => {
        lists.set(legacyKey, ["102"])
        return Promise.resolve(false)
      })

      await run()

      expect(lists.get(legacyKey)).toEqual(["102"])
    })

    test("a queue of only invalid entries does not hold the trigger", async () => {
      seedQueue(["abc", null])

      await expect(run()).resolves.toEqual({ status: "noEligibleMessage" })

      expect(mockFindManyByIds).not.toHaveBeenCalled()
      expect(mockFindManyByRefs).not.toHaveBeenCalled()
    })

    test("findManyByRefs failing propagates and leaves the queue untouched", async () => {
      seedQueue([{ id: "201", createdAt: T }])
      mockFindManyByRefs.mockRejectedValue(new Error("shard down"))

      await expect(run()).rejects.toThrow("shard down")

      expect(mockQueueRemove).not.toHaveBeenCalled()
      expect(mockDispatchReply).not.toHaveBeenCalled()
    })
  })
})

describe("claimQueuedMessagesForReply", () => {
  // Job 1 (trigger 101) read its batch; these came while it was running.
  const claim = () =>
    claimQueuedMessagesForReply({
      contactInbox: contactInbox as never,
      conversation: conversation as never,
      triggerMessageId: "101",
    })
  const keywordRule = {
    id: "rule-1",
    type: "inbound",
    keywords: ["ship"],
    conditions: null,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    taken.clear()
    mockQueueGetAll.mockImplementation((key: string) =>
      Promise.resolve([...(lists.get(key) ?? [])]),
    )
    mockQueueRemove.mockImplementation((key: string, values: unknown[]) => {
      lists.set(
        key,
        (lists.get(key) ?? []).filter((entry) => !values.includes(entry)),
      )
      return Promise.resolve()
    })
    mockFindManyByIds.mockResolvedValue([])
    mockGetAll.mockResolvedValue([keywordRule])
  })

  test("takes every queued message into the reply, so their jobs stop", async () => {
    const lamp = { id: "102", createdAt: T }
    seedQueue([], [lamp])
    mockFindManyByRefs.mockResolvedValue([row("102", T, "that lamp")])

    await expect(claim()).resolves.toEqual({
      ownedIds: new Set(["102"]),
      queuedIds: new Set(),
    })
    expect(lists.get(refKey)).toEqual([])
    expect(taken.get(takenKey)).toEqual({ "102": "101" })

    // The job BullMQ kept for 102 then stops, as for a message read with a batch.
    await expect(
      processPendingMessages({
        contactInbox: contactInbox as never,
        conversation: conversation as never,
        triggerMessageId: "102",
      }),
    ).resolves.toEqual({ status: "takenByAnotherJob" })
  })

  test("stops at the first message a Keyword answers, leaving it and later ones queued", async () => {
    const lamp = { id: "102", createdAt: T }
    const shipping = { id: "103", createdAt: T }
    const battery = { id: "104", createdAt: T }
    seedQueue([], [lamp, shipping, battery])
    mockFindManyByRefs.mockResolvedValue([
      row("102", T, "that lamp"),
      row("103", T, "ship to Hanoi?"),
      row("104", T, "battery life?"),
    ])

    await expect(claim()).resolves.toEqual({
      ownedIds: new Set(["102"]),
      queuedIds: new Set(["103", "104"]),
    })
    expect(lists.get(refKey)).toEqual([shipping, battery])
    expect(taken.get(takenKey)).toEqual({ "102": "101" })
  })

  test("an empty queue writes nothing and returns the rest of the batch the job read", async () => {
    seedQueue([])
    taken.set(takenKey, { "100": "101", "099": "098" })

    await expect(claim()).resolves.toEqual({
      ownedIds: new Set(["100"]),
      queuedIds: new Set(),
    })
    expect(mockQueueRemove).not.toHaveBeenCalled()
    expect(mockFindManyByRefs).not.toHaveBeenCalled()
  })
})
