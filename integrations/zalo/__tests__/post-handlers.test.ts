import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }))

vi.mock("../src/lib/http-client", () => ({
  ZaloHttpClient: {
    createAuthenticatedClient: () => ({ get: mockGet }),
  },
}))

vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const { ZaloException } = await import("../src/lib/exception")
const { postHandlers } = await import("../src/handlers/post")

const ctx = { auth: { tokens: { accessToken: "tok" } } } as never

const article = (overrides: Record<string, unknown> = {}) => ({
  id: "a-1",
  type: "normal",
  title: "Khai trương chi nhánh mới",
  status: "show",
  link_view: "https://post.oa.zalo.me/d/123?id=a-1&pageId=123",
  thumb: "https://cdn.zalo.me/a-1.jpg",
  total_view: 120,
  total_share: 4,
  create_date: 1_700_000_000_000,
  ...overrides,
})

const listResponse = (medias: unknown[], total?: number) => ({
  error: 0,
  message: "Success",
  data: { medias, ...(total === undefined ? {} : { total }) },
})

describe("zalo post handlers", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("maps an article to a channel post with its title and link", async () => {
    mockGet.mockResolvedValue(listResponse([article()], 1))

    const page = await postHandlers.listPosts?.({
      ctx,
      data: { limit: 10 },
    } as never)

    expect(mockGet).toHaveBeenCalledWith(
      "v2.0/article/getslice?offset=0&limit=10&type=normal",
    )
    expect(page).toEqual({
      items: [
        {
          authorExternalId: null,
          authorName: null,
          caption: "Khai trương chi nhánh mới",
          commentsCount: null,
          contentType: "link",
          externalPostId: "a-1",
          liveStatus: null,
          mediaType: "article",
          permalink: "https://post.oa.zalo.me/d/123?id=a-1&pageId=123",
          publishedAt: new Date(1_700_000_000_000),
          reactionsCount: null,
          sharesCount: 4,
          thumbnailUrl: "https://cdn.zalo.me/a-1.jpg",
          viewsCount: 120,
        },
      ],
      hiddenExternalPostIds: [],
      nextCursor: null,
    })
  })

  test("pages by offset, at most 10 articles a page", async () => {
    mockGet.mockResolvedValue(
      listResponse(
        Array.from({ length: 10 }, (_, index) => article({ id: `a-${index}` })),
        25,
      ),
    )

    const page = await postHandlers.listPosts?.({
      ctx,
      data: { cursor: "10", limit: 50 },
    } as never)

    expect(mockGet).toHaveBeenCalledWith(
      "v2.0/article/getslice?offset=10&limit=10&type=normal",
    )
    expect(page?.nextCursor).toBe("20")
  })

  test("reports hidden articles apart and skips a malformed one", async () => {
    mockGet.mockResolvedValue(
      listResponse([
        article({ id: "shown" }),
        article({ id: "hidden", status: "hide" }),
        { title: "no id" },
      ]),
    )

    const page = await postHandlers.listPosts?.({
      ctx,
      data: { limit: 10 },
    } as never)

    expect(page?.items.map((item) => item.externalPostId)).toEqual(["shown"])
    expect(page?.hiddenExternalPostIds).toEqual(["hidden"])
  })

  test("rejects a cursor it did not issue as an invalid payload", async () => {
    const error = await postHandlers
      .listPosts?.({ ctx, data: { cursor: "abc", limit: 10 } } as never)
      .catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ChannelError)
    expect((error as ChannelError).category).toBe(
      ChannelErrorCategory.PAYLOAD_INVALID,
    )
    expect(mockGet).not.toHaveBeenCalled()
  })

  test("maps an invalid access token to an auth failure", async () => {
    mockGet.mockRejectedValue(
      new ZaloException("Access token is invalid", 400, -124),
    )

    const error = await postHandlers
      .listPosts?.({ ctx, data: { limit: 10 } } as never)
      .catch((caught: unknown) => caught)

    expect((error as ChannelError).category).toBe(
      ChannelErrorCategory.AUTH_FAILED,
    )
  })

  test("reads one article by id", async () => {
    mockGet.mockResolvedValue({
      error: 0,
      message: "Success",
      data: article({
        id: 987,
        thumb: null,
        cover: { photo_url: "https://cdn/c.jpg" },
      }),
    })

    const post = await postHandlers.getPost?.({
      ctx,
      data: { postId: "987" },
    } as never)

    expect(mockGet).toHaveBeenCalledWith("v2.0/article/getdetail?id=987")
    expect(post).toMatchObject({
      externalPostId: "987",
      thumbnailUrl: "https://cdn/c.jpg",
    })
  })

  test("reports a hidden article read by id as gone", async () => {
    mockGet.mockResolvedValue({
      error: 0,
      message: "Success",
      data: article({ status: "hide" }),
    })

    const error = await postHandlers
      .getPost?.({ ctx, data: { postId: "a-1" } } as never)
      .catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ChannelError)
    expect((error as ChannelError).category).toBe(
      ChannelErrorCategory.NOT_FOUND,
    )
  })
})
