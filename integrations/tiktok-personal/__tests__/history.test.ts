import type { TikTokMessage } from "tca-js"
import { describe, expect, it, vi } from "vitest"
import {
  fetchTiktokConversationHistory,
  fetchTiktokHistoryContacts,
  listTiktokHistoryConversations,
  type TiktokHistoryApi,
} from "../src/runtime/history"

const OWN = "100"
const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse("2026-12-01T00:00:00Z")
const CUTOFF = NOW - 90 * DAY

const conversationId = (peer: string) => `0:1:${OWN}:${peer}`

const message = (
  peer: string,
  index: number,
  createdAt: number,
  overrides: Partial<TikTokMessage> = {},
): TikTokMessage =>
  ({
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
    ...overrides,
  }) as TikTokMessage

const conversation = (id: string, participants: string[]) => ({
  conversationId: id,
  conversationShortId: "1",
  participants,
  peerId: participants.find((uid) => uid !== OWN) ?? "",
})

const paced = () => ({
  pauseMs: 0,
  signal: new AbortController().signal,
})

describe("listTiktokHistoryConversations", () => {
  it("pages until a page has nothing in the window and skips group chats", async () => {
    const pages = [
      {
        conversations: [
          conversation(conversationId("1"), [OWN, "1"]),
          conversation("0:2:group", [OWN, "1", "2"]),
        ],
        messages: [
          message("1", 1, NOW - DAY),
          { ...message("x", 1, NOW - DAY), conversationId: "0:2:group" },
        ],
        cursor: "10",
        hasMore: true,
      },
      {
        conversations: [conversation(conversationId("2"), [OWN, "2"])],
        messages: [message("2", 1, NOW - 100 * DAY)],
        cursor: "20",
        hasMore: true,
      },
      {
        conversations: [conversation(conversationId("3"), [OWN, "3"])],
        messages: [message("3", 1, NOW - DAY)],
        cursor: "30",
        hasMore: false,
      },
    ]
    const getConversations = vi.fn((cursor?: string) => {
      const index = cursor ? Number(cursor) / 10 : 0
      return Promise.resolve(
        pages[index] as NonNullable<(typeof pages)[number]>,
      )
    })
    const api = { getConversations } as unknown as TiktokHistoryApi

    const result = await listTiktokHistoryConversations({
      ...paced(),
      api,
      ownUserId: OWN,
      cutoff: CUTOFF,
      max: 500,
    })

    expect(result.conversations.map((item) => item.peerId)).toEqual(["1"])
    expect(result.skipped).toBe(1)
    // The second page had only old chats, so the third is never read.
    expect(getConversations).toHaveBeenCalledTimes(2)
  })

  it("stops at the cap", async () => {
    const getConversations = vi.fn((cursor?: string) => {
      const start = Number(cursor ?? "0")
      const peers = Array.from({ length: 10 }, (_, i) => String(start + i + 1))
      return Promise.resolve({
        conversations: peers.map((peer) =>
          conversation(conversationId(peer), [OWN, peer]),
        ),
        messages: peers.map((peer) => message(peer, 1, NOW - DAY)),
        cursor: String(start + 10),
        hasMore: true,
      })
    })
    const result = await listTiktokHistoryConversations({
      ...paced(),
      api: { getConversations } as unknown as TiktokHistoryApi,
      ownUserId: OWN,
      cutoff: CUTOFF,
      max: 25,
    })
    expect(result.conversations).toHaveLength(25)
    expect(getConversations).toHaveBeenCalledTimes(3)
  })
})

describe("fetchTiktokConversationHistory", () => {
  const ref = { conversationId: conversationId("1"), conversationShortId: "71" }

  it("pages back to the cutoff and leaves out system notices", async () => {
    const pages = [
      {
        messages: [
          message("1", 5, NOW - DAY),
          message("1", 4, NOW - 2 * DAY, { kind: "system" }),
          message("1", 3, NOW - 3 * DAY, { isSelf: true, senderId: OWN }),
        ],
        hasMore: true,
      },
      {
        messages: [
          message("1", 2, NOW - 10 * DAY),
          message("1", 1, CUTOFF - 1),
        ],
        hasMore: true,
      },
    ]
    const getMessages = vi.fn(
      async (_ref: unknown, opts?: { before?: string }) =>
        (opts?.before ? pages[1] : pages[0]) as NonNullable<
          (typeof pages)[number]
        >,
    )
    const onPage = vi.fn(async () => undefined)

    const handed = await fetchTiktokConversationHistory({
      ...paced(),
      api: { getMessages } as unknown as TiktokHistoryApi,
      ref,
      ownUserId: OWN,
      cutoff: CUTOFF,
      onPage,
    })

    expect(handed).toBe(3)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(getMessages.mock.calls[1]?.[1]).toMatchObject({ before: "3" })
    const firstPage = onPage.mock.calls[0]?.[0] as unknown as {
      serverMessageId: string
      fromSelf: boolean
    }[]
    expect(firstPage.map((item) => item.serverMessageId)).toEqual([
      "s-1-5",
      "s-1-3",
    ])
    expect(firstPage[1]?.fromSelf).toBe(true)
  })

  it("stops when the cursor does not move", async () => {
    const getMessages = vi.fn(async () => ({
      messages: [message("1", 9, NOW - DAY)],
      hasMore: true,
    }))
    const handed = await fetchTiktokConversationHistory({
      ...paced(),
      api: { getMessages } as unknown as TiktokHistoryApi,
      ref,
      ownUserId: OWN,
      cutoff: CUTOFF,
      onPage: vi.fn(async () => undefined),
    })
    expect(handed).toBe(1)
    expect(getMessages).toHaveBeenCalledTimes(2)
  })
})

describe("fetchTiktokHistoryContacts", () => {
  it("keeps people TikTok did not answer for with their uid only", async () => {
    const getUsers = vi.fn(async (uids: string[]) =>
      uids
        .filter((uid) => uid !== "2")
        .map((uid) => ({
          uid,
          uniqueId: `user${uid}`,
          nickname: `Name ${uid}`,
          avatar: "",
          avatars: [],
        })),
    )
    const result = await fetchTiktokHistoryContacts({
      ...paced(),
      api: { getUsers } as unknown as TiktokHistoryApi,
      uids: ["1", "2"],
    })
    expect(result.contacts.get("1")).toMatchObject({
      sourceId: "1",
      firstName: "Name 1",
      sourceUsername: "user1",
    })
    expect(result.contacts.get("2")).toEqual({ sourceId: "2" })
    expect(result.failed).toBe(0)
  })

  it("counts a refused group as failed", async () => {
    const result = await fetchTiktokHistoryContacts({
      ...paced(),
      api: {
        getUsers: vi.fn(() => Promise.reject(new Error("blocked"))),
      } as unknown as TiktokHistoryApi,
      uids: ["1"],
    })
    expect(result.failed).toBe(1)
    expect(result.contacts.get("1")).toEqual({ sourceId: "1" })
  })
})
