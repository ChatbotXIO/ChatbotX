import { AuthException } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"

const get = vi.fn()

vi.mock("../src/lib/http-client", () => ({
  createTiktokBusinessClient: () => ({ get }),
}))

const { TiktokAPIException } = await import("../src/exception")
const { contactHandlers } = await import("../src/handlers/contact")

const ctx = (scopes: string[], username: string | null = "shop") =>
  ({
    auth: {
      metadata: { openId: "biz-1", scopes, username: username ?? undefined },
      tokens: { accessToken: "token" },
    },
  }) as never

beforeEach(() => {
  vi.clearAllMocks()
})

describe("contactHandlers.getPostDetails", () => {
  test("without the video.list scope it returns a partial result with the derived link and makes no HTTP call", async () => {
    await expect(
      contactHandlers.getPostDetails?.({
        ctx: ctx([]),
        data: { postId: "7203946942097902849" },
      }),
    ).resolves.toEqual({
      partial: true,
      permalink: "https://www.tiktok.com/@shop/video/7203946942097902849",
    })
    expect(get).not.toHaveBeenCalled()
  })

  test("a partial result carries no permalink when the username is unknown", async () => {
    const result = await contactHandlers.getPostDetails?.({
      ctx: ctx([], null),
      data: { postId: "1" },
    })
    expect(result).toMatchObject({ partial: true })
    expect(result?.permalink).toBeUndefined()
  })

  test("a found video maps to the neutral details with one filtered call", async () => {
    get.mockResolvedValueOnce({
      code: 0,
      data: {
        videos: [
          {
            caption: "My video",
            create_time: 1_793_577_600,
            item_id: "7203946942097902849",
            share_url: "https://www.tiktok.com/@shop/video/7203946942097902849",
            thumbnail_url: "https://cdn.example/t.jpg",
          },
        ],
      },
    })

    await expect(
      contactHandlers.getPostDetails?.({
        ctx: ctx(["video.list"]),
        data: { postId: "7203946942097902849" },
      }),
    ).resolves.toEqual({
      caption: "My video",
      permalink: "https://www.tiktok.com/@shop/video/7203946942097902849",
      publishedAt: new Date(1_793_577_600 * 1000),
      thumbnailUrl: "https://cdn.example/t.jpg",
    })
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith(
      "business/videos/list/",
      expect.objectContaining({
        searchParams: expect.objectContaining({
          business_id: "biz-1",
          filters: JSON.stringify({ video_ids: ["7203946942097902849"] }),
        }),
      }),
    )
  })

  test("a list that ignores the filter is not reported as not found", async () => {
    get.mockResolvedValueOnce({
      code: 0,
      data: { videos: [{ item_id: "another-video" }] },
    })

    await expect(
      contactHandlers.getPostDetails?.({
        ctx: ctx(["video.list"]),
        data: { postId: "1" },
      }),
    ).resolves.toEqual({
      partial: true,
      permalink: "https://www.tiktok.com/@shop/video/1",
    })
  })

  test("a video the account does not list yet returns a partial result", async () => {
    get.mockResolvedValueOnce({ code: 0, data: { videos: [] } })

    await expect(
      contactHandlers.getPostDetails?.({
        ctx: ctx(["video.list"]),
        data: { postId: "1" },
      }),
    ).resolves.toEqual({
      partial: true,
      permalink: "https://www.tiktok.com/@shop/video/1",
    })
    expect(get).toHaveBeenCalledTimes(1)
  })

  test("a rejected access token is re-thrown so the SDK can refresh and retry", async () => {
    get.mockResolvedValueOnce({
      code: 40_105,
      message: "Access token is incorrect or has been revoked.",
    })

    await expect(
      contactHandlers.getPostDetails?.({
        ctx: ctx(["video.list"]),
        data: { postId: "1" },
      }),
    ).rejects.toBeInstanceOf(AuthException)
  })

  test("a TikTok business API error is re-thrown, not turned into a partial result", async () => {
    get.mockResolvedValueOnce({ code: 50_000, message: "internal error" })

    await expect(
      contactHandlers.getPostDetails?.({
        ctx: ctx(["video.list"]),
        data: { postId: "1" },
      }),
    ).rejects.toBeInstanceOf(TiktokAPIException)
  })
})
