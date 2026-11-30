import { ChannelErrorCategory } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { InstagramException } from "../src/exception"

vi.mock("../src/apis/post", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/apis/post")>()),
  listManagedMedia: vi.fn(),
  getManagedMedia: vi.fn(),
}))

const api = await import("../src/apis/post")
const { postHandlers } = await import("../src/handlers/post")

const list = api.listManagedMedia as ReturnType<typeof vi.fn>
const get = api.getManagedMedia as ReturnType<typeof vi.fn>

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
  new InstagramException("e", status ?? 400, code, subCode)

beforeEach(() => {
  list.mockReset()
  get.mockReset()
})

describe("instagram-facebook post handlers error mapping", () => {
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
})
