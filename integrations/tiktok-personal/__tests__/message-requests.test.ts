import type { TikTokMessage } from "tca-js"
import { describe, expect, it, vi } from "vitest"
import { createTiktokMessageRequestPoller } from "../src/runtime/message-requests"

const NOW = 1_800_000_000_000
const HOUR = 60 * 60 * 1000

const message = (
  index: string,
  createdAt: number,
  shortId = "7001",
): TikTokMessage =>
  ({
    serverMessageId: `s${shortId}-${index}`,
    conversationId: "0:1:111:222",
    conversationShortId: shortId,
    index,
    type: 7,
    kind: "text",
    senderId: "222",
    isSelf: false,
    text: "hi",
    image: null,
    sticker: null,
    reactions: [],
    content: null,
    createdAt,
    clientMessageId: "",
    ext: {},
    stranger: true,
  }) as TikTokMessage

const conversation = (shortId: string, last: TikTokMessage | null) => ({
  conversationId: "0:1:111:222",
  conversationShortId: shortId,
  unread: 1,
  participants: ["111", "222"],
  lastMessage: last,
})

type Conversation = ReturnType<typeof conversation>

/** A request list served in pages of `pageSize`, the cursor being an offset. */
const apiWith = (
  conversations: Conversation[],
  messages: Record<string, TikTokMessage[] | Error>,
  pageSize = 20,
) => ({
  getStrangerConversations: vi.fn((cursor: string) => {
    const start = Number(cursor)
    const slice = conversations.slice(start, start + pageSize)
    const next = start + slice.length
    return Promise.resolve({
      conversations: slice,
      cursor: String(next),
      hasMore: next < conversations.length,
      totalUnread: conversations.length,
    })
  }),
  getStrangerMessages: vi.fn((shortId: string) => {
    const found = messages[shortId] ?? []
    return found instanceof Error
      ? Promise.reject(found)
      : Promise.resolve(found)
  }),
})

const delivered = (deliver: ReturnType<typeof vi.fn>) =>
  deliver.mock.calls.map(([m]) => (m as TikTokMessage).serverMessageId)

describe("createTiktokMessageRequestPoller", () => {
  it("hands on a recent request's messages oldest first, once", async () => {
    const newer = message("2", NOW - HOUR)
    const older = message("1", NOW - 2 * HOUR)
    const api = apiWith([conversation("7001", newer)], {
      "7001": [newer, older],
    })
    const deliver = vi.fn(() => true)
    const poller = createTiktokMessageRequestPoller({
      api,
      deliver,
      now: () => NOW,
    })

    await expect(poller.poll()).resolves.toEqual({
      conversations: 1,
      messages: 2,
    })
    expect(delivered(deliver)).toEqual(["s7001-1", "s7001-2"])

    // Nothing new: the request is not read again.
    await poller.poll()
    expect(api.getStrangerMessages).toHaveBeenCalledTimes(1)
    expect(deliver).toHaveBeenCalledTimes(2)
  })

  it("leaves old requests and old messages alone", async () => {
    const stale = message("1", NOW - 3 * 24 * HOUR)
    const recent = message("3", NOW - HOUR, "7002")
    const api = apiWith(
      [conversation("7001", stale), conversation("7002", recent)],
      { "7002": [recent, message("2", NOW - 2 * 24 * HOUR, "7002")] },
    )
    const deliver = vi.fn(() => true)
    await createTiktokMessageRequestPoller({
      api,
      deliver,
      now: () => NOW,
    }).poll()

    expect(api.getStrangerMessages).toHaveBeenCalledWith("7002")
    expect(api.getStrangerMessages).toHaveBeenCalledTimes(1)
    expect(delivered(deliver)).toEqual(["s7002-3"])
  })

  it("reads every page of the request list", async () => {
    const conversations: Conversation[] = []
    const messages: Record<string, TikTokMessage[]> = {}
    for (let i = 0; i < 21; i++) {
      const shortId = String(8000 + i)
      const last = message("1", NOW - HOUR, shortId)
      conversations.push(conversation(shortId, last))
      messages[shortId] = [last]
    }
    const api = apiWith(conversations, messages)
    const deliver = vi.fn(() => true)
    const poller = createTiktokMessageRequestPoller({
      api,
      deliver,
      now: () => NOW,
    })

    await expect(poller.poll()).resolves.toEqual({
      conversations: 21,
      messages: 21,
    })
    expect(api.getStrangerConversations).toHaveBeenNthCalledWith(1, "0", 20)
    expect(api.getStrangerConversations).toHaveBeenNthCalledWith(2, "20", 20)
    expect(new Set(delivered(deliver)).size).toBe(21)
  })

  it("tries a request again when a message could not be queued", async () => {
    const last = message("1", NOW - HOUR)
    const api = apiWith([conversation("7001", last)], { "7001": [last] })
    const deliver = vi
      .fn<(m: TikTokMessage) => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true)
    const poller = createTiktokMessageRequestPoller({
      api,
      deliver,
      now: () => NOW,
    })

    await expect(poller.poll()).resolves.toEqual({
      conversations: 0,
      messages: 0,
    })
    // The queue is back: the same message is handed on again, then settled.
    await expect(poller.poll()).resolves.toEqual({
      conversations: 1,
      messages: 1,
    })
    await poller.poll()
    expect(deliver).toHaveBeenCalledTimes(2)
  })

  it("treats a rejected hand-off like a failed one", async () => {
    const last = message("1", NOW - HOUR)
    const api = apiWith([conversation("7001", last)], { "7001": [last] })
    const onError = vi.fn()
    const deliver = vi
      .fn<(m: TikTokMessage) => Promise<boolean>>()
      .mockRejectedValueOnce(new Error("queue down"))
      .mockResolvedValue(true)
    const poller = createTiktokMessageRequestPoller({
      api,
      deliver,
      onError,
      now: () => NOW,
    })

    await poller.poll()
    await poller.poll()
    expect(deliver).toHaveBeenCalledTimes(2)
    expect(onError).toHaveBeenCalledOnce()
  })

  it("keeps reading the other requests when one fails", async () => {
    const broken = message("1", NOW - HOUR, "7001")
    const fine = message("1", NOW - HOUR, "7002")
    const api = apiWith(
      [conversation("7001", broken), conversation("7002", fine)],
      { "7001": new Error("IM_ERROR"), "7002": [fine] },
    )
    const onError = vi.fn()
    const deliver = vi.fn(() => true)
    const poller = createTiktokMessageRequestPoller({
      api,
      deliver,
      onError,
      now: () => NOW,
    })

    await expect(poller.poll()).resolves.toEqual({
      conversations: 1,
      messages: 1,
    })
    expect(delivered(deliver)).toEqual(["s7002-1"])
    expect(onError).toHaveBeenCalledOnce()

    // The broken one is tried again, the settled one is not.
    await poller.poll()
    expect(api.getStrangerMessages.mock.calls.map(([id]) => id)).toEqual([
      "7001",
      "7002",
      "7001",
    ])
  })

  it("reports a failed list read instead of throwing", async () => {
    const onError = vi.fn()
    const poller = createTiktokMessageRequestPoller({
      api: {
        getStrangerConversations: () => Promise.reject(new Error("IM_ERROR")),
        getStrangerMessages: vi.fn(),
      },
      deliver: vi.fn(() => true),
      onError,
      now: () => NOW,
    })
    await expect(poller.poll()).resolves.toEqual({
      conversations: 0,
      messages: 0,
    })
    expect(onError).toHaveBeenCalledOnce()
  })
})
