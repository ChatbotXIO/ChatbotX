import { beforeEach, describe, expect, it, vi } from "vitest"

const { mockGet, mockGetWithHeaders } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockGetWithHeaders: vi.fn(),
}))

vi.mock("../src/lib/http-client", () => ({
  instagramFacebookCoexistGraphClient: {
    get: mockGet,
    getWithHeaders: mockGetWithHeaders,
  },
}))

const {
  fetchInstagramFacebookConversationMessages,
  listInstagramFacebookConversations,
} = await import("../src/apis/sync")

describe("Instagram (Facebook) coexist sync API", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("lists conversations from the Page node filtered to platform=instagram", async () => {
    mockGetWithHeaders.mockResolvedValue({
      data: {
        data: [{ id: "conv-1", updated_time: "2026-08-01T10:00:00+0000" }],
        paging: { cursors: { after: "next-1" }, next: "https://next" },
      },
      headers: new Headers({
        "x-app-usage": JSON.stringify({ call_count: 12, total_time: 5 }),
      }),
    })

    const result = await listInstagramFacebookConversations({
      pageId: "page-1",
      accessToken: "page-token-1",
      version: "v22.0",
    })

    expect(mockGetWithHeaders).toHaveBeenCalledWith(
      "v22.0/page-1/conversations",
      expect.objectContaining({
        headers: { Authorization: "Bearer page-token-1" },
        searchParams: expect.objectContaining({
          platform: "instagram",
          fields: "id,participants,updated_time",
        }),
      }),
    )
    expect(result.data).toEqual([
      { id: "conv-1", updated_time: "2026-08-01T10:00:00+0000" },
    ])
    expect(result.after).toBe("next-1")
    expect(result.appUsage?.call_count).toBe(12)
  })

  it("ignores malformed x-app-usage headers", async () => {
    mockGetWithHeaders.mockResolvedValue({
      data: { data: [{ id: "conv-1" }] },
      headers: new Headers({ "x-app-usage": "not-json" }),
    })

    const result = await listInstagramFacebookConversations({
      pageId: "page-1",
      accessToken: "page-token-1",
      version: "v22.0",
    })

    expect(result.data).toEqual([{ id: "conv-1" }])
    expect(result.appUsage).toBeNull()
  })

  it("parses nested messages.data and hydrates missing detail internally", async () => {
    mockGetWithHeaders.mockResolvedValue({
      data: {
        id: "conv-1",
        messages: {
          data: [{ id: "msg-1" }],
          paging: { cursors: { after: "next-msg" }, next: "https://next" },
        },
      },
      headers: new Headers(),
    })
    mockGet.mockResolvedValue({
      id: "msg-1",
      created_time: "2026-08-01T10:00:00+0000",
      from: { id: "user-1", username: "customer" },
      message: "hello",
    })

    const result = await fetchInstagramFacebookConversationMessages({
      conversationId: "conv-1",
      accessToken: "page-token-1",
      version: "v22.0",
    })

    expect(mockGetWithHeaders).toHaveBeenCalledWith(
      "v22.0/conv-1",
      expect.objectContaining({
        searchParams: {
          fields:
            "messages{id,created_time,from,to,message,attachments,is_unsupported}",
        },
      }),
    )
    expect(mockGet).toHaveBeenCalledWith(
      "v22.0/msg-1",
      expect.objectContaining({
        searchParams: expect.objectContaining({
          fields: "id,created_time,from,to,message,attachments,is_unsupported",
        }),
      }),
    )
    expect(result.data).toEqual([
      {
        id: "msg-1",
        created_time: "2026-08-01T10:00:00+0000",
        from: { id: "user-1", username: "customer" },
        message: "hello",
      },
    ])
    expect(result.after).toBe("next-msg")
  })

  it("keeps ref-only messages when detail hydration fails", async () => {
    mockGetWithHeaders.mockResolvedValue({
      data: {
        id: "conv-1",
        messages: { data: [{ id: "msg-1" }, { id: "msg-2" }] },
      },
      headers: new Headers(),
    })
    mockGet
      .mockRejectedValueOnce(new Error("detail unavailable"))
      .mockResolvedValueOnce({
        id: "msg-2",
        created_time: "2026-08-01T10:00:00+0000",
        from: { id: "user-1" },
        message: "ok",
      })

    const result = await fetchInstagramFacebookConversationMessages({
      conversationId: "conv-1",
      accessToken: "page-token-1",
      version: "v22.0",
    })

    expect(result.data).toEqual([
      { id: "msg-1" },
      {
        id: "msg-2",
        created_time: "2026-08-01T10:00:00+0000",
        from: { id: "user-1" },
        message: "ok",
      },
    ])
  })

  it("lists conversations with the given page size, and the default without one", async () => {
    mockGetWithHeaders.mockResolvedValue({
      data: { data: [] },
      headers: new Headers(),
    })

    await listInstagramFacebookConversations({
      pageId: "page-1",
      accessToken: "t",
      limit: 25,
    })
    await listInstagramFacebookConversations({
      pageId: "page-1",
      accessToken: "t",
    })

    const limits = mockGetWithHeaders.mock.calls.map(
      ([, options]) => options.searchParams.limit,
    )
    expect(limits).toEqual(["25", "100"])
  })

  it("hydrateDetails:false keeps ref-only messages and makes no detail call; the default still hydrates", async () => {
    mockGetWithHeaders.mockResolvedValue({
      data: { id: "conv-1", messages: { data: [{ id: "msg-1" }] } },
      headers: new Headers(),
    })
    mockGet.mockResolvedValue({ id: "msg-1", message: "hi", created_time: "x" })

    const light = await fetchInstagramFacebookConversationMessages({
      conversationId: "conv-1",
      accessToken: "t",
      hydrateDetails: false,
    })
    expect(light.data).toEqual([{ id: "msg-1" }])
    expect(mockGet).not.toHaveBeenCalled()

    await fetchInstagramFacebookConversationMessages({
      conversationId: "conv-1",
      accessToken: "t",
    })
    expect(mockGet).toHaveBeenCalledOnce()
  })
})
