import { HTTPError, NetworkError, type NormalizedOptions } from "ky"
import { describe, expect, test, vi } from "vitest"

const logger = vi.hoisted(() => ({ error: vi.fn() }))
vi.mock("../src/logger", () => ({ facebookAdsLogger: logger }))

import {
  type AdsProviderErrorCategory,
  classifyAdsProviderError,
  FacebookAdsException,
  isGraphTransportError,
  redactTokens,
  rescue,
} from "../src/exception"

const TOKEN = "EAAB-SECRET-TOKEN"

describe("rescue token redaction", () => {
  test("a non-HTTP error whose message carries the request URL never leaks the token", async () => {
    const message = `Request timed out: POST https://graph.facebook.com/v25.0/act_9/customaudiences?access_token=${TOKEN}&appsecret_proof=abc123&fields=id`
    const error = await rescue("/act_9/customaudiences", () =>
      Promise.reject(new Error(message)),
    ).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(FacebookAdsException)
    const text = (error as FacebookAdsException).message
    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain("abc123")
    expect(text).toContain("access_token=[REDACTED]")
    expect(text).toContain("fields=id")
  })

  test("redactTokens hides bare Meta tokens and bearer credentials", () => {
    const token = `EAAB${"x9".repeat(30)}`
    const out = redactTokens(
      `Invalid token ${token}; Authorization: Bearer 123|secret-value`,
    )
    expect(out).not.toContain(token)
    expect(out).not.toContain("secret-value")
    expect(out).toContain("[REDACTED]")
  })

  test("redactTokens leaves messages without tokens untouched", () => {
    expect(redactTokens("plain failure")).toBe("plain failure")
  })
})

describe("rescue and isGraphTransportError with real ky errors", () => {
  const url = "https://graph.facebook.com/v25.0/oauth/access_token"
  const httpError = (status: number) =>
    new HTTPError(
      new Response(JSON.stringify({ error: { message: "nope" } }), {
        status,
        headers: { "content-type": "application/json" },
      }),
      new Request(url),
      {} as NormalizedOptions,
    )
  const rescued = (error: Error) =>
    rescue("/oauth/access_token", () => Promise.reject(error)).catch(
      (caught: unknown) => caught,
    )

  test("a ky NetworkError (DNS / connection failure) is transient", async () => {
    const error = await rescued(
      new NetworkError(new Request(url), {
        cause: new TypeError("fetch failed"),
      }),
    )

    expect(error).toBeInstanceOf(FacebookAdsException)
    expect((error as FacebookAdsException).type).toBe("network")
    expect(isGraphTransportError(error)).toBe(true)
  })

  test.each([
    408, 429, 500, 503,
  ])("an HTTP %i answer is transient", async (status) => {
    expect(isGraphTransportError(await rescued(httpError(status)))).toBe(true)
  })

  test("a 400 answer is permanent", async () => {
    expect(isGraphTransportError(await rescued(httpError(400)))).toBe(false)
  })
})

describe("classifyAdsProviderError", () => {
  const graphError = (
    code: number,
    subCode?: number,
    status = 400,
  ): FacebookAdsException =>
    new FacebookAdsException("x", status, code, subCode)

  test.each<[number, number | undefined, AdsProviderErrorCategory]>([
    [190, undefined, "tokenInvalid"],
    [190, 460, "tokenInvalid"],
    [190, 463, "tokenInvalid"],
    [102, undefined, "tokenInvalid"],
    [80_000, 2_446_079, "accountThrottled"],
    [80_000, undefined, "accountThrottled"],
    [80_004, 2_446_079, "accountThrottled"],
    [17, undefined, "accountThrottled"],
    [613, 5_044_001, "accountThrottled"],
    [4, undefined, "appThrottled"],
    [4, 1_504_022, "appThrottled"],
    [4, 1_504_039, "appThrottled"],
    [10, undefined, "permissionMissing"],
    [200, undefined, "permissionMissing"],
    [299, undefined, "permissionMissing"],
    [100, 1_487_534, "dataTooLarge"],
    [100, 1_504_018, "dataTooLarge"],
    [2, 1_504_038, "dataTooLarge"],
    [100, 33, "permissionMissing"],
    [100, 1, "invalidRequest"],
    // Graph codes 1 and 2 are Meta's own "temporary issue" answers (HTTP 400 included); an Insights timeout keeps its own subcode.
    [1, undefined, "providerUnavailable"],
    [2, undefined, "providerUnavailable"],
    [2, 1_504_038, "dataTooLarge"],
  ])("code %s / subcode %s is %s", (code, subCode, category) => {
    expect(classifyAdsProviderError(graphError(code, subCode)).category).toBe(
      category,
    )
  })

  test("transport failures are providerUnavailable", () => {
    expect(
      classifyAdsProviderError(graphError(1, undefined, 503)).category,
    ).toBe("providerUnavailable")
  })

  test("a throttle code on a 429 stays a throttle and carries the wait hint", () => {
    const error = graphError(80_000, 2_446_079, 429)
    error.retryAfterSeconds = 120

    expect(classifyAdsProviderError(error)).toEqual({
      category: "accountThrottled",
      retryAfterSeconds: 120,
    })
  })
})

describe("rescue failure log", () => {
  const url = "https://graph.facebook.com/v25.0/b_1/content?access_token=SECRET"
  // ky fills `data` from the body when it builds the error; the test does it by hand.
  const failWith = async (response: Response) => {
    logger.error.mockClear()
    const failure = new HTTPError(
      response.clone(),
      new Request(url),
      {} as NormalizedOptions,
    )
    const isJson = response.headers.get("content-type")?.includes("json")
    failure.data = isJson ? await response.json() : await response.text()
    await rescue("/b_1/content", () => Promise.reject(failure)).catch(
      () => undefined,
    )
    return JSON.stringify(logger.error.mock.calls)
  }

  test("logs the Graph identifiers and never the message", async () => {
    const logged = await failWith(
      new Response(
        JSON.stringify({
          error: {
            code: 190,
            error_subcode: 463,
            type: "OAuthException",
            fbtrace_id: "TRACE1",
            message: `bad token ${TOKEN} for jane@example.test +84912345678 client_secret=s3cret`,
          },
        }),
        { status: 401, headers: { "content-type": "application/json" } },
      ),
    )

    expect(logged).toContain("TRACE1")
    expect(logged).toContain("OAuthException")
    expect(logged).toContain("463")
    for (const secret of [
      TOKEN,
      "jane@example.test",
      "84912345678",
      "s3cret",
    ]) {
      expect(logged).not.toContain(secret)
    }
  })

  test("logs the content type, length and auth error of a body that is not a Graph error, never the body", async () => {
    const logged = await failWith(
      new Response(
        `<html>denied jane@example.test {"access_token":"opaque-1"}</html>`,
        {
          status: 401,
          headers: {
            "content-type": "text/html",
            "www-authenticate":
              'OAuth "Facebook Platform" "invalid_token" "Invalid OAuth access token"',
            "x-fb-trace-id": "TRACE2",
          },
        },
      ),
    )

    expect(logged).toContain("text/html")
    expect(logged).toContain("invalid_token")
    expect(logged).toContain("TRACE2")
    expect(logged).toContain("bodyLength")
    for (const secret of [
      TOKEN,
      "jane@example.test",
      "opaque-1",
      "denied",
      "graph.facebook.com",
    ]) {
      expect(logged).not.toContain(secret)
    }
  })

  test("logs a short error code from a plain JSON body, and nothing else from it", async () => {
    const logged = await failWith(
      new Response(
        JSON.stringify({ error: "invalid_token", detail: "jane@example.test" }),
        {
          status: 401,
          headers: { "content-type": "application/json" },
        },
      ),
    )

    expect(logged).toContain("invalid_token")
    expect(logged).not.toContain("jane@example.test")
  })

  test("drops identifiers that are not plain codes and reads only the auth error", async () => {
    const logged = await failWith(
      new Response(
        JSON.stringify({
          error: {
            code: "jane@example.test",
            error_subcode: { note: "call +84912345678" },
            fbtrace_id: "has spaces and jane@example.test",
          },
        }),
        {
          status: 401,
          headers: {
            "content-type": 'application/json; customer="jane@example.test"',
            "www-authenticate":
              'Bearer realm="customer-acme", error="invalid_token"',
          },
        },
      ),
    )

    expect(logged).toContain("invalid_token")
    for (const secret of [
      "jane@example.test",
      "84912345678",
      "customer-acme",
    ]) {
      expect(logged).not.toContain(secret)
    }
  })

  test("ignores an error-like value inside another header parameter", async () => {
    const logged = await failWith(
      new Response("denied", {
        status: 401,
        headers: { "www-authenticate": 'Bearer customer-error="JaneSmith"' },
      }),
    )

    expect(logged).not.toContain("JaneSmith")
  })
})
