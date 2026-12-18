import { server } from "@chatbotx.io/vitest-config/msw"
import { HttpResponse, http } from "msw"
import { describe, expect, test } from "vitest"
import {
  buildAuthorizationUrl,
  exchangeAuthCode,
  isTiktokAdsTransportError,
  listAdvertisers,
  revokeAccessToken,
  TiktokAdsException,
  TiktokAdsTransportError,
} from "../src"

const BASE = "https://business-api.tiktok.com/open_api/v1.3"
const app = { appId: "app-1", secret: "secret-1" }

const thrownBy = async (fn: () => Promise<unknown>): Promise<unknown> => {
  try {
    await fn()
  } catch (error) {
    return error
  }
  throw new Error("expected a rejection")
}

describe("exchangeAuthCode", () => {
  test("posts the app credential and auth code and returns token and scope ids", async () => {
    let body: unknown
    server.use(
      http.post(`${BASE}/oauth2/access_token/`, async ({ request }) => {
        body = await request.json()
        return HttpResponse.json({
          code: 0,
          message: "OK",
          data: { access_token: "tok", advertiser_ids: ["1"], scope: [4, 2] },
        })
      }),
    )
    const grant = await exchangeAuthCode(app, "code-1")
    expect(body).toEqual({
      app_id: "app-1",
      secret: "secret-1",
      auth_code: "code-1",
    })
    expect(grant).toEqual({
      auth: { accessToken: "tok" },
      scopes: [4, 2],
      advertiserIds: ["1"],
    })
  })

  test("a non-zero code on HTTP 200 is an answer, not a success", async () => {
    server.use(
      http.post(`${BASE}/oauth2/access_token/`, () =>
        HttpResponse.json({
          code: 40_002,
          message: "Invalid auth_code",
          request_id: "r-1",
        }),
      ),
    )
    const error = await thrownBy(() => exchangeAuthCode(app, "bad"))
    expect(error).toBeInstanceOf(TiktokAdsException)
    expect(error).toMatchObject({ code: 40_002, requestId: "r-1" })
    expect(isTiktokAdsTransportError(error)).toBe(false)
  })

  test("an HTTP 5xx is a transport error and is not retried", async () => {
    let calls = 0
    server.use(
      http.post(`${BASE}/oauth2/access_token/`, () => {
        calls += 1
        return new HttpResponse(null, { status: 502 })
      }),
    )
    const error = await thrownBy(() => exchangeAuthCode(app, "code-1"))
    expect(isTiktokAdsTransportError(error)).toBe(true)
    expect(calls).toBe(1)
  })
})

const SECRET = "very-secret-value-123"
const TOKEN = "tok-secret-456"
const AUTH_CODE = "auth-code-secret-789"

/** Everything a logger or Sentry could read from an error. */
const everythingOf = (error: unknown): string => {
  const e = error as Error
  return [
    String(error),
    e.message,
    e.stack ?? "",
    JSON.stringify(error, Object.getOwnPropertyNames(error)),
    JSON.stringify(e.cause ?? null),
  ].join("\n")
}

describe("no secret leaves the integration in an error", () => {
  const secretApp = { appId: "app-1", secret: SECRET }

  test.each([
    ["an HTTP 502", () => new HttpResponse(null, { status: 502 })],
    ["an HTTP 401", () => new HttpResponse(null, { status: 401 })],
    ["a network failure", () => HttpResponse.error()],
  ])("advertiser/get with %s", async (_label, respond) => {
    server.use(http.get(`${BASE}/oauth2/advertiser/get/`, () => respond()))

    const error = await thrownBy(() => listAdvertisers(secretApp, TOKEN))

    expect(error).toBeInstanceOf(TiktokAdsTransportError)
    const text = everythingOf(error)
    expect(text).not.toContain(SECRET)
    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain("secret=")
    expect(text).not.toContain("http")
    expect(text).toContain("oauth2/advertiser/get")
  })

  test("advertiser/get with a TikTok code != 0 carries code and request id only", async () => {
    server.use(
      http.get(`${BASE}/oauth2/advertiser/get/`, () =>
        HttpResponse.json({
          code: 40_105,
          message: "Access token is incorrect",
          request_id: "req-1",
        }),
      ),
    )

    const error = await thrownBy(() => listAdvertisers(secretApp, TOKEN))

    expect(error).toMatchObject({ code: 40_105, requestId: "req-1" })
    expect(everythingOf(error)).not.toContain(SECRET)
  })

  test("a body that is not the envelope is a sanitized exception", async () => {
    server.use(
      http.get(`${BASE}/oauth2/advertiser/get/`, () =>
        HttpResponse.json({ nope: SECRET }),
      ),
    )

    const error = await thrownBy(() => listAdvertisers(secretApp, TOKEN))

    expect(error).toBeInstanceOf(TiktokAdsException)
    expect(everythingOf(error)).not.toContain(SECRET)
  })

  test("access_token and revoke_token failures carry no auth code, secret or token", async () => {
    server.use(
      http.post(`${BASE}/oauth2/access_token/`, () => HttpResponse.error()),
      http.post(
        `${BASE}/oauth2/revoke_token/`,
        () => new HttpResponse(null, { status: 500 }),
      ),
    )

    for (const error of [
      await thrownBy(() => exchangeAuthCode(secretApp, AUTH_CODE)),
      await thrownBy(() => revokeAccessToken(secretApp, TOKEN)),
    ]) {
      const text = everythingOf(error)
      for (const value of [SECRET, TOKEN, AUTH_CODE]) {
        expect(text).not.toContain(value)
      }
    }
  })

  test("a timeout is retryable and sanitized", async () => {
    server.use(
      http.get(`${BASE}/oauth2/advertiser/get/`, () => {
        throw new DOMException("timed out", "TimeoutError")
      }),
    )

    const error = await thrownBy(() => listAdvertisers(secretApp, TOKEN))

    expect(isTiktokAdsTransportError(error)).toBe(true)
    expect(everythingOf(error)).not.toContain(SECRET)
  })
})

describe("listAdvertisers", () => {
  test("sends the token in the Access-Token header and maps the list", async () => {
    let header: string | null = null
    let query: URLSearchParams | undefined
    server.use(
      http.get(`${BASE}/oauth2/advertiser/get/`, ({ request }) => {
        header = request.headers.get("Access-Token")
        query = new URL(request.url).searchParams
        return HttpResponse.json({
          code: 0,
          data: {
            list: [
              { advertiser_id: "111", advertiser_name: "Shop" },
              { advertiser_id: "222" },
            ],
          },
        })
      }),
    )
    const advertisers = await listAdvertisers(app, "tok")
    expect(header).toBe("tok")
    expect(query?.get("app_id")).toBe("app-1")
    expect(query?.get("secret")).toBe("secret-1")
    expect(advertisers).toEqual([
      { advertiserId: "111", name: "Shop" },
      { advertiserId: "222", name: "222" },
    ])
  })
})

describe("revokeAccessToken", () => {
  test("posts the token and rejects a non-zero code", async () => {
    server.use(
      http.post(`${BASE}/oauth2/revoke_token/`, () =>
        HttpResponse.json({ code: 40_105, message: "token invalid" }),
      ),
    )
    expect(await thrownBy(() => revokeAccessToken(app, "tok"))).toBeInstanceOf(
      TiktokAdsException,
    )
  })
})

describe("buildAuthorizationUrl", () => {
  test("sets state and replaces an existing one", () => {
    const url = buildAuthorizationUrl(
      "https://business-api.tiktok.com/portal/auth?app_id=1&state=old&redirect_uri=https%3A%2F%2Fx",
      "sess.nonce",
    )
    const parsed = new URL(url)
    expect(parsed.searchParams.getAll("state")).toEqual(["sess.nonce"])
    expect(parsed.searchParams.get("app_id")).toBe("1")
    expect(parsed.searchParams.get("redirect_uri")).toBe("https://x")
  })
})
