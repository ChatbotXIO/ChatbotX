import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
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
  title: string
  code: number
  subCode?: number
  status?: number
  category: ChannelErrorCategory
}

// What a background read may conclude from each Graph answer: only a clear
// rejection is permanent; transient and ambiguous answers stay retryable.
const CASES: Case[] = [
  {
    title: "auth (190)",
    code: 190,
    category: ChannelErrorCategory.AUTH_FAILED,
  },
  {
    title: "rate limit (4)",
    code: 4,
    category: ChannelErrorCategory.RATE_LIMITED,
  },
  {
    title: "business-use-case limit (80002)",
    code: 80_002,
    category: ChannelErrorCategory.RATE_LIMITED,
  },
  {
    title: "transient (2)",
    code: 2,
    status: 500,
    category: ChannelErrorCategory.NETWORK_ERROR,
  },
  {
    title: "unknown (1)",
    code: 1,
    category: ChannelErrorCategory.NETWORK_ERROR,
  },
  {
    title: "permission (10)",
    code: 10,
    category: ChannelErrorCategory.PERMISSION_DENIED,
  },
  {
    title: "does not exist or missing permission (100/33)",
    code: 100,
    subCode: 33,
    category: ChannelErrorCategory.UNKNOWN,
  },
  {
    title: "bare OAuthException outside the auth codes (code 5)",
    code: 5,
    status: 400,
    category: ChannelErrorCategory.UNKNOWN,
  },
]

const raw = ({ code, subCode, status }: Case) =>
  new InstagramException("e", status ?? 400, code, subCode)

beforeEach(() => {
  list.mockReset()
  get.mockReset()
})

describe("instagram-facebook post handlers error mapping", () => {
  test.each(CASES)("listPosts maps $title", async (testCase) => {
    list.mockRejectedValueOnce(raw(testCase))

    await expect(listPosts()).rejects.toMatchObject({
      category: testCase.category,
    })
  })

  test.each(CASES)("getPost maps $title", async (testCase) => {
    get.mockRejectedValueOnce(raw(testCase))

    const error = await getPost().catch((e: unknown) => e)

    expect(error).toBeInstanceOf(ChannelError)
    expect(error).toMatchObject({ category: testCase.category })
  })

  test("keeps the type and the original exception for the logs", async () => {
    const cause = raw({
      title: "",
      code: 190,
      category: ChannelErrorCategory.AUTH_FAILED,
    })
    list.mockRejectedValueOnce(cause)

    const error = await listPosts().catch((e: unknown) => e)

    expect((error as ChannelError).getOriginError()).toBe(cause)
    expect((error as ChannelError).code).toBe(190)
  })

  test("an unrecognised error becomes UNKNOWN, not a raw exception", async () => {
    list.mockRejectedValueOnce(new Error("boom"))

    await expect(listPosts()).rejects.toMatchObject({
      category: ChannelErrorCategory.UNKNOWN,
    })
  })

  test("a NOT_FOUND ChannelError from the read is reported as UNKNOWN", async () => {
    get.mockRejectedValueOnce(
      new ChannelError("gone", ChannelErrorCategory.NOT_FOUND, { code: 100 }),
    )

    await expect(getPost()).rejects.toMatchObject({
      category: ChannelErrorCategory.UNKNOWN,
      message: "gone",
    })
  })

  test("listPosts returns the page unchanged on success", async () => {
    const page = { items: [], nextCursor: null }
    list.mockResolvedValueOnce(page)

    await expect(listPosts()).resolves.toBe(page)
  })
})
