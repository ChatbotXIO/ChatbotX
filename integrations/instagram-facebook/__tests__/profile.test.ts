import { ChannelError } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"

const get = vi.hoisted(() => vi.fn())
vi.mock("../src/lib/http-client", () => ({
  instagramGraphClient: { get },
}))

const { getInstagramFacebookProfile } = await import("../src/apis/profile")
const { InstagramAPIException } = await import("../src/exception")

const graphError = (code: number, httpStatus: number) =>
  new InstagramAPIException("failed", httpStatus, code, undefined, undefined, {
    errorBody: { error: { code, message: "failed" } },
    httpStatus,
  })

beforeEach(() => {
  vi.clearAllMocks()
})

describe("getInstagramFacebookProfile", () => {
  test("reads bio and website of the linked account", async () => {
    get.mockResolvedValue({ biography: "Hi", website: "https://a.example" })

    const result = await getInstagramFacebookProfile({
      accessToken: "page-token",
      igId: "178",
    })

    expect(result).toMatchObject({
      facts: { about: "Hi", website: "https://a.example", phone: null },
      status: "ok",
    })
    expect(get).toHaveBeenCalledWith(
      "v23.0/178",
      expect.objectContaining({
        headers: { Authorization: "Bearer page-token" },
      }),
    )
  })

  test("a permission error is noPermission", async () => {
    get.mockRejectedValue(graphError(200, 403))

    await expect(
      getInstagramFacebookProfile({ accessToken: "t", igId: "1" }),
    ).resolves.toEqual({ status: "noPermission" })
  })

  test("a field the endpoint does not offer yields no facts, not a failure", async () => {
    get.mockRejectedValue(graphError(100, 400))

    const result = await getInstagramFacebookProfile({
      accessToken: "t",
      igId: "1",
    })

    expect(result.status).toBe("ok")
  })

  test("a rate limit throws so the job retries", async () => {
    get.mockRejectedValue(graphError(4, 429))

    await expect(
      getInstagramFacebookProfile({ accessToken: "t", igId: "1" }),
    ).rejects.toBeInstanceOf(ChannelError)
  })

  test.each([
    190, 368,
  ])("code %s throws and is not stored as noPermission", async (code) => {
    get.mockRejectedValue(graphError(code, 400))

    await expect(
      getInstagramFacebookProfile({ accessToken: "t", igId: "1" }),
    ).rejects.toBeInstanceOf(ChannelError)
  })
})
