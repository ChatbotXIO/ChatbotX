import { ChannelErrorCategory } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { MessengerException } from "../src/exception"

vi.mock("../src/apis/post", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/apis/post")>()),
  listPagePosts: vi.fn(),
  getManagedPost: vi.fn(),
  getPostsMetrics: vi.fn(),
}))

const api = await import("../src/apis/post")
const { postHandlers } = await import("../src/handlers/post")

const list = api.listPagePosts as ReturnType<typeof vi.fn>
const get = api.getManagedPost as ReturnType<typeof vi.fn>
const metrics = api.getPostsMetrics as ReturnType<typeof vi.fn>

const ctx = { auth: { metadata: {}, tokens: { accessToken: "t" } } } as never

const listPosts = () =>
  postHandlers.listPosts?.({ ctx, data: { limit: 10 } } as never)
const getPost = () =>
  postHandlers.getPost?.({ ctx, data: { postId: "p1" } } as never)

type Case = {
  code: number
  subCode?: number
  status?: number
}

const raw = ({ code, subCode, status }: Case) =>
  new MessengerException("e", status ?? 400, code, subCode)

beforeEach(() => {
  list.mockReset()
  get.mockReset()
  metrics.mockReset()
})

describe("messenger post handlers error mapping", () => {
  test("reads the sub-code of the raw exception: 100/33 is UNKNOWN, not permanent", async () => {
    list.mockRejectedValueOnce(raw({ code: 100, subCode: 33 }))
    get.mockRejectedValueOnce(raw({ code: 100, subCode: 33 }))

    await expect(listPosts()).rejects.toMatchObject({
      category: ChannelErrorCategory.UNKNOWN,
    })
    await expect(getPost()).rejects.toMatchObject({
      category: ChannelErrorCategory.UNKNOWN,
    })
  })

  test("an unrecognised error becomes UNKNOWN, not a raw exception", async () => {
    list.mockRejectedValueOnce(new Error("boom"))

    await expect(listPosts()).rejects.toMatchObject({
      category: ChannelErrorCategory.UNKNOWN,
    })
  })

  test("a metrics read that throws a raw exception reads as a retryable ChannelError", async () => {
    metrics.mockRejectedValueOnce(raw({ code: 2, status: 500 }))

    await expect(
      postHandlers.getPostsMetrics?.({
        ctx,
        data: { postIds: ["p1"] },
      } as never),
    ).rejects.toMatchObject({ category: ChannelErrorCategory.NETWORK_ERROR })
  })
})
