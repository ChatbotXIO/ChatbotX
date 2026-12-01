import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"

const get = vi.fn()

vi.mock("../src/lib/http-client", () => ({
  createTiktokBusinessClient: () => ({ get }),
}))

const { postHandlers } = await import("../src/handlers/post")
const { TiktokAPIException, TiktokAuthException } = await import(
  "../src/exception"
)

const ctx = {
  auth: {
    metadata: { openId: "biz-1", scopes: ["video.list"], username: "shop" },
    tokens: { accessToken: "token" },
  },
} as never

beforeEach(() => {
  vi.clearAllMocks()
})

describe("postHandlers.getPostsMetrics", () => {
  test("reads the counts of the requested videos through the video list", async () => {
    get.mockResolvedValueOnce({
      code: 0,
      data: {
        videos: [
          { item_id: "v0", comments: 1, likes: 2, shares: 3, video_views: 4 },
        ],
      },
    })

    await expect(
      postHandlers.getPostsMetrics?.({ ctx, data: { postIds: ["v0"] } }),
    ).resolves.toEqual([
      {
        commentsCount: 1,
        externalPostId: "v0",
        reactionsCount: 2,
        sharesCount: 3,
        viewsCount: 4,
      },
    ])
  })
})

describe("postHandlers error mapping", () => {
  const listArgs = { ctx, data: { limit: 20 } }

  test("a rejected access token stays an AuthException for the SDK's refresh-and-retry", async () => {
    get.mockResolvedValueOnce({
      code: 40_105,
      message: "Access token is incorrect",
    })

    await expect(postHandlers.listPosts?.(listArgs)).rejects.toBeInstanceOf(
      TiktokAuthException,
    )
  })

  test("a refused permission becomes a PERMISSION_DENIED ChannelError", async () => {
    get.mockResolvedValueOnce({ code: 40_002, message: "permission_denied" })

    await expect(postHandlers.listPosts?.(listArgs)).rejects.toMatchObject({
      category: ChannelErrorCategory.PERMISSION_DENIED,
    })
  })

  test("any other API failure keeps its retryable shape", async () => {
    get.mockResolvedValueOnce({ code: 50_000, message: "system error" })

    const error = await postHandlers.listPosts?.(listArgs).catch((e) => e)

    expect(error).toBeInstanceOf(TiktokAPIException)
    expect(error).not.toBeInstanceOf(ChannelError)
  })
})
