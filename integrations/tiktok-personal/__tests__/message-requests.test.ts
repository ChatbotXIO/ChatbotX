import type { TikTokMessage } from "tca-js"
import { describe, expect, it, vi } from "vitest"
import { createTiktokMessageRequestPoller } from "../src/runtime/message-requests"

const NOW = 1_800_000_000_000
const HOUR = 60 * 60 * 1000

const message = (index: string, createdAt: number): TikTokMessage =>
  ({
    serverMessageId: `s${index}`,
    conversationId: "0:1:111:222",
    conversationShortId: "7001",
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

const apiWith = (
  conversations: ReturnType<typeof conversation>[],
  messages: Record<string, TikTokMessage[]>,
) => ({
  getStrangerConversations: vi.fn(() =>
    Promise.resolve({
      conversations,
      cursor: "0",
      hasMore: false,
      totalUnread: conversations.length,
    }),
  ),
  getStrangerMessages: vi.fn((shortId: string) =>
    Promise.resolve(messages[shortId] ?? []),
  ),
})

describe("createTiktokMessageRequestPoller", () => {
  it("hands on a recent request's messages oldest first, once", async () => {
    const newer = message("2", NOW - HOUR)
    const older = message("1", NOW - 2 * HOUR)
    const api = apiWith([conversation("7001", newer)], {
      "7001": [newer, older],
    })
    const deliver = vi.fn()
    const poller = createTiktokMessageRequestPoller({
      api,
      deliver,
      now: () => NOW,
    })

    await expect(poller.poll()).resolves.toEqual({
      conversations: 1,
      messages: 2,
    })
    expect(deliver.mock.calls.map(([m]) => m.index)).toEqual(["1", "2"])

    // Nothing new: the request is not read again.
    await poller.poll()
    expect(api.getStrangerMessages).toHaveBeenCalledTimes(1)
    expect(deliver).toHaveBeenCalledTimes(2)
  })

  it("leaves old requests and old messages alone", async () => {
    const stale = message("1", NOW - 3 * 24 * HOUR)
    const recent = message("3", NOW - HOUR)
    const api = apiWith(
      [conversation("7001", stale), conversation("7002", recent)],
      { "7002": [recent, message("2", NOW - 2 * 24 * HOUR)] },
    )
    const deliver = vi.fn()
    await createTiktokMessageRequestPoller({
      api,
      deliver,
      now: () => NOW,
    }).poll()

    expect(api.getStrangerMessages).toHaveBeenCalledWith("7002")
    expect(api.getStrangerMessages).toHaveBeenCalledTimes(1)
    expect(deliver.mock.calls.map(([m]) => m.index)).toEqual(["3"])
  })

  it("reports a failed read instead of throwing", async () => {
    const onError = vi.fn()
    const poller = createTiktokMessageRequestPoller({
      api: {
        getStrangerConversations: () => Promise.reject(new Error("IM_ERROR")),
        getStrangerMessages: vi.fn(),
      },
      deliver: vi.fn(),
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
