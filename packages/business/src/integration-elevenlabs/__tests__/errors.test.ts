import { describe, expect, test } from "vitest"
import { elevenLabsFailureOf } from "../errors"

const body = (code: string, status = "x") =>
  JSON.stringify({ detail: { code, message: "m", status } })

describe("elevenLabsFailureOf", () => {
  test.each([
    [401, body("invalid_api_key"), "voiceKeyInvalid"],
    [401, body("missing_api_key"), "voiceKeyInvalid"],
    [401, body("unauthorized"), "voiceKeyInvalid"],
    [403, undefined, "voiceKeyInvalid"],
    [402, body("insufficient_credits"), "voiceQuotaExceeded"],
    [402, undefined, "voiceQuotaExceeded"],
    [429, body("daily_generation_limit_reached"), "voiceQuotaExceeded"],
    [404, body("voice_not_found"), "voiceNotFound"],
    [429, body("rate_limit_exceeded"), "voiceRateLimited"],
    [429, body("concurrent_limit_exceeded"), "voiceRateLimited"],
    [503, body("system_busy"), "voiceRateLimited"],
    [500, body("internal"), "voiceFailed"],
    [undefined, undefined, "voiceFailed"],
  ] as const)("%s %s is %s", (status, responseBody, expected) => {
    expect(elevenLabsFailureOf({ body: responseBody, status })).toBe(expected)
  })

  test("a 401 whose reason is quota_exceeded (the legacy body) is quota, not a bad key", () => {
    const legacy = JSON.stringify({
      detail: { status: "quota_exceeded", message: "You have 0 credits left." },
    })
    expect(elevenLabsFailureOf({ body: legacy, status: 401 })).toBe(
      "voiceQuotaExceeded",
    )
  })

  test("a plain-text detail is read too", () => {
    expect(
      elevenLabsFailureOf({
        body: JSON.stringify({ detail: "quota_exceeded" }),
        status: 401,
      }),
    ).toBe("voiceQuotaExceeded")
    expect(
      elevenLabsFailureOf({
        body: "Too many concurrent requests",
        status: 429,
      }),
    ).toBe("voiceRateLimited")
  })
})
