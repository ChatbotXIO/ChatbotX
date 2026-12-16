import { HTTPError, NetworkError, type NormalizedOptions } from "ky"
import { describe, expect, test } from "vitest"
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
    [10, undefined, "accessTierLimited"],
    [200, undefined, "permissionMissing"],
    [299, undefined, "permissionMissing"],
    [100, 1_487_534, "dataTooLarge"],
    [100, 1_504_018, "dataTooLarge"],
    [2, 1_504_038, "dataTooLarge"],
    [100, 33, "permissionMissing"],
    [100, 1, "invalidRequest"],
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
