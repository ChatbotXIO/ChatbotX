import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listForConversation: vi.fn(),
  findByIdWithUrls: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  messageService: {
    listForConversation: mocks.listForConversation,
    findByIdWithUrls: mocks.findByIdWithUrls,
  },
}))

const { findMessage, listMessages } = await import(
  "../src/features/messages/queries"
)
const { decodeCursor, encodeCursor } = await import(
  "../src/lib/pagination/cursor-pagination"
)

const MICRO_TEXT = "2026-12-09T10:10:25.949123Z"
const MS_DATE = new Date("2026-12-09T10:10:25.949Z")

describe("message queries adapter", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listForConversation.mockResolvedValue({ data: [], nextCursor: null })
    mocks.findByIdWithUrls.mockResolvedValue({
      id: "msg-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      attachments: [],
    })
  })

  test("findMessage delegates to messageService without resolving a session", async () => {
    // A workspace-token request has no better-auth session — see
    // public-list-queries-no-session.test.ts.
    const createdAt = new Date("2026-06-01T00:00:00Z")

    await findMessage({ id: "msg-1", workspaceId: "ws-1", createdAt })

    expect(mocks.findByIdWithUrls).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "msg-1",
      createdAt,
    })
  })

  test("listMessages delegates the request as-is when no cursor is given", async () => {
    await listMessages({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      perPage: 20,
    })

    expect(mocks.listForConversation).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      contactInboxId: undefined,
      cursor: undefined,
      limit: 20,
    })
  })

  test("listMessages returns null cursors when the service reports no next page", async () => {
    const result = await listMessages({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      perPage: 20,
    })

    expect(result.nextCursor).toBeNull()
    expect(result.prevCursor).toBeNull()
  })

  test("a page's next cursor keeps the microsecond text and the next request passes it on", async () => {
    mocks.listForConversation.mockResolvedValueOnce({
      data: [],
      nextCursor: {
        createdAt: MS_DATE,
        createdAtText: MICRO_TEXT,
        id: "9",
        shardId: "s1",
      },
    })

    const first = await listMessages({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      perPage: 1,
    })
    await listMessages({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      perPage: 1,
      cursor: first.nextCursor ?? undefined,
    })

    expect(decodeCursor(first.nextCursor)).toMatchObject({
      createdAtText: MICRO_TEXT,
    })
    expect(mocks.listForConversation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        cursor: {
          createdAt: MS_DATE,
          createdAtText: MICRO_TEXT,
          id: "9",
        },
      }),
    )
  })

  test("an old cursor with a shardId and no createdAtText is still accepted (the shardId is ignored)", async () => {
    const cursor = encodeCursor({
      direction: "prev",
      createdAt: MS_DATE,
      id: "9",
      shardId: "s1",
    })

    await listMessages({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      perPage: 1,
      cursor,
    })

    expect(mocks.listForConversation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        cursor: {
          createdAt: MS_DATE,
          createdAtText: undefined,
          id: "9",
        },
      }),
    )
  })
})

describe("cursor createdAtText validation", () => {
  const cursorWith = (createdAtText: string, createdAt: Date = MS_DATE) =>
    encodeCursor({ direction: "prev", createdAt, createdAtText, id: "9" })

  test("round trips the exact microsecond text", () => {
    expect(decodeCursor(cursorWith(MICRO_TEXT))).toMatchObject({
      createdAt: MS_DATE,
      createdAtText: MICRO_TEXT,
    })
  })

  test.each([
    ["an injection attempt", "'; drop table x; --"],
    ["an impossible calendar date", "2026-02-31T10:10:25.949123Z"],
    ["an empty text", ""],
    ["a short offset that Date cannot parse", "2026-01-01T10:00:00+07"],
    ["a form other than the repository text", "2026-12-09 10:10:25.949123+00"],
  ])("rejects %s", (_label, createdAtText) => {
    expect(decodeCursor(cursorWith(createdAtText))).toBeNull()
  })
})
