import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"

const get = vi.hoisted(() => vi.fn())
vi.mock("../src/lib/http-client", () => ({
  facebookGraphClient: { get },
}))

const { getFacebookPageProfile } = await import("../src/apis/page-profile")
const { MessengerAPIException } = await import("../src/exception")

const graphError = (code: number, httpStatus: number) =>
  new MessengerAPIException("failed", httpStatus, code, undefined, undefined, {
    errorBody: { error: { code, message: "failed" } },
    httpStatus,
  })

beforeEach(() => {
  vi.clearAllMocks()
})

describe("getFacebookPageProfile", () => {
  test("maps the Page fields and turns empty or missing ones into null", async () => {
    get.mockResolvedValue({
      about: "We sell shoes",
      category: "Shoe store",
      description: "  ",
      hours: { mon_1_close: "17:00", mon_1_open: "09:00" },
      single_line_address: "1 Main St",
      website: "https://shoes.example",
    })

    const result = await getFacebookPageProfile({
      accessToken: "page-token",
      pageId: "123",
    })

    expect(result).toEqual({
      facts: {
        about: "We sell shoes",
        address: "1 Main St",
        category: "Shoe store",
        description: null,
        hours: "mon_1_close=17:00, mon_1_open=09:00",
        phone: null,
        website: "https://shoes.example",
      },
      status: "ok",
    })
    expect(get).toHaveBeenCalledWith(
      "v23.0/123",
      expect.objectContaining({
        headers: { Authorization: "Bearer page-token" },
      }),
    )
  })

  test("a permission error is noPermission", async () => {
    get.mockRejectedValue(graphError(10, 403))

    await expect(
      getFacebookPageProfile({ accessToken: "t", pageId: "1" }),
    ).resolves.toEqual({ status: "noPermission" })
  })

  test("a rate limit throws so the job retries", async () => {
    get.mockRejectedValue(graphError(4, 429))

    const error = await getFacebookPageProfile({
      accessToken: "t",
      pageId: "1",
    }).catch((err: unknown) => err)

    expect(error).toBeInstanceOf(ChannelError)
    expect((error as ChannelError).category).toBe(
      ChannelErrorCategory.RATE_LIMITED,
    )
  })

  test("a temporary error throws", async () => {
    get.mockRejectedValue(graphError(2, 503))

    await expect(
      getFacebookPageProfile({ accessToken: "t", pageId: "1" }),
    ).rejects.toBeInstanceOf(ChannelError)
  })

  test("code 200 is noPermission when the request without phone also fails", async () => {
    get.mockRejectedValue(graphError(200, 403))

    await expect(
      getFacebookPageProfile({ accessToken: "t", pageId: "1" }),
    ).resolves.toEqual({ status: "noPermission" })
    expect(get).toHaveBeenCalledTimes(2)
  })

  test("a refused phone costs only the phone: retried without it", async () => {
    get.mockRejectedValueOnce(graphError(10, 403)).mockResolvedValueOnce({
      about: "We sell shoes",
    })

    const result = await getFacebookPageProfile({
      accessToken: "t",
      pageId: "1",
    })

    expect(result).toMatchObject({
      facts: { about: "We sell shoes", phone: null },
      status: "ok",
    })
    const fieldsOf = (call: number) =>
      get.mock.calls[call]?.[1].searchParams.fields as string
    expect(fieldsOf(0)).toContain("phone")
    expect(fieldsOf(1)).not.toContain("phone")
  })

  test.each([
    190, 368, 341,
  ])("code %s throws and is not stored as noPermission", async (code) => {
    get.mockRejectedValue(graphError(code, 400))

    await expect(
      getFacebookPageProfile({ accessToken: "t", pageId: "1" }),
    ).rejects.toBeInstanceOf(ChannelError)
    expect(get).toHaveBeenCalledTimes(1)
  })
})
