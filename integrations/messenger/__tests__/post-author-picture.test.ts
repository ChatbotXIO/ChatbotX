import { beforeEach, describe, expect, test, vi } from "vitest"

const get = vi.hoisted(() => vi.fn())

vi.mock("../src/lib/http-client", () => ({ facebookGraphClient: { get } }))
vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))

import { fetchFacebookPostAuthorPictureUrl } from "../src/apis/post-author-picture"

/** A Graph error the way the HTTP client hands it over. */
const graphError = (code: number, message: string) => ({
  errorBody: { error: { code, message, type: "OAuthException" } },
  httpStatus: 400,
})

const call = () =>
  fetchFacebookPostAuthorPictureUrl({ accessToken: "TOKEN", authorId: "u-1" })

describe("fetchFacebookPostAuthorPictureUrl", () => {
  beforeEach(() => get.mockReset())

  test("reads a person's large picture with the token in a header", async () => {
    get.mockResolvedValue({
      picture: { data: { url: "https://scontent.fbcdn.net/u.jpg" } },
    })

    await expect(call()).resolves.toBe("https://scontent.fbcdn.net/u.jpg")
    const [endpoint, options] = get.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(endpoint.endsWith("/u-1")).toBe(true)
    expect(options.searchParams).toEqual({ fields: "picture.type(large)" })
    expect(options.headers).toEqual({ Authorization: "Bearer TOKEN" })
    expect(get).toHaveBeenCalledTimes(1)
  })

  test("a silhouette or an empty answer is no picture", async () => {
    get.mockResolvedValueOnce({
      picture: { data: { is_silhouette: true, url: "https://x/s.jpg" } },
    })
    get.mockResolvedValueOnce({})

    await expect(call()).resolves.toBeNull()
    await expect(call()).resolves.toBeNull()
  })

  test("an App creator (Graph error 12 on picture) gets its logo instead", async () => {
    get.mockRejectedValueOnce(
      graphError(
        12,
        "Application picture edge is deprecated for versions v4.0 and higher",
      ),
    )
    get.mockResolvedValueOnce({
      logo_url: "https://scontent.fbcdn.net/app.png",
    })

    await expect(call()).resolves.toBe("https://scontent.fbcdn.net/app.png")
    const [, options] = get.mock.calls[1] as [string, Record<string, unknown>]
    expect(options.searchParams).toEqual({ fields: "logo_url" })
  })

  test("an App without a logo has no picture", async () => {
    get.mockRejectedValueOnce(graphError(12, "deprecated"))
    get.mockResolvedValueOnce({})

    await expect(call()).resolves.toBeNull()
  })

  test("any other Graph error is thrown without a second call", async () => {
    get.mockRejectedValueOnce(graphError(190, "Invalid OAuth access token"))

    await expect(call()).rejects.toMatchObject({ code: 190 })
    expect(get).toHaveBeenCalledTimes(1)
  })
})
