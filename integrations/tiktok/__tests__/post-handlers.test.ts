import { beforeEach, describe, expect, test, vi } from "vitest"

const get = vi.fn()

vi.mock("../src/lib/http-client", () => ({
  createTiktokBusinessClient: () => ({ get }),
}))

const { postHandlers } = await import("../src/handlers/post")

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
