import { ChannelError } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"

const get = vi.hoisted(() => vi.fn())
vi.mock("../src/lib/http-client", () => ({
  instagramBusinessClient: { get },
}))

const { getInstagramProfile } = await import("../src/apis/profile")
const { InstagramAPIException } = await import("../src/exception")

const graphError = (code: number, httpStatus: number, subCode?: number) =>
  new InstagramAPIException("failed", httpStatus, code, subCode, undefined, {
    errorBody: { error: { code, error_subcode: subCode, message: "failed" } },
    httpStatus,
  })

beforeEach(() => {
  vi.clearAllMocks()
})

describe("getInstagramProfile", () => {
  test("reads bio and website; everything else is null", async () => {
    get.mockResolvedValue({ biography: "Hello", website: "" })

    const result = await getInstagramProfile({ accessToken: "t" })

    expect(result).toEqual({
      facts: {
        about: "Hello",
        address: null,
        category: null,
        description: null,
        hours: null,
        phone: null,
        website: null,
      },
      status: "ok",
    })
    expect(get).toHaveBeenCalledWith(
      "v22.0/me",
      expect.objectContaining({ headers: { Authorization: "Bearer t" } }),
    )
  })

  test("a permission error is noPermission", async () => {
    get.mockRejectedValue(graphError(10, 403))

    await expect(getInstagramProfile({ accessToken: "t" })).resolves.toEqual({
      status: "noPermission",
    })
  })

  test("a field the endpoint does not offer yields no facts, not a failure", async () => {
    get.mockRejectedValue(graphError(100, 400))

    const result = await getInstagramProfile({ accessToken: "t" })

    expect(result.status).toBe("ok")
  })

  test("a rate limit throws so the job retries", async () => {
    get.mockRejectedValue(graphError(4, 429))

    await expect(
      getInstagramProfile({ accessToken: "t" }),
    ).rejects.toBeInstanceOf(ChannelError)
  })

  test.each([
    190, 368,
  ])("code %s throws and is not stored as noPermission", async (code) => {
    get.mockRejectedValue(graphError(code, 400))

    await expect(
      getInstagramProfile({ accessToken: "t" }),
    ).rejects.toBeInstanceOf(ChannelError)
  })
})
