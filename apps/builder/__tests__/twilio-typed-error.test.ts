// @vitest-environment node
import { describe, expect, test, vi } from "vitest"

vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

import { ChatbotXException } from "@chatbotx.io/business/errors"
import { TwilioApiError, TwilioAuthError } from "@chatbotx.io/twilio"
import {
  TWILIO_AUTH_FAILED,
  toTypedTwilioError,
} from "@/lib/twilio/typed-error"

const statusOf = (error: unknown) => (error as ChatbotXException).httpStatusCode

describe("toTypedTwilioError", () => {
  test("a request timeout (AbortSignal.timeout) is provider-unavailable 502", () => {
    const error = toTypedTwilioError(
      new DOMException(
        "The operation was aborted due to timeout",
        "TimeoutError",
      ),
    )
    expect(error).toBeInstanceOf(ChatbotXException)
    expect(statusOf(error)).toBe(502)
  })

  test("an aborted request is provider-unavailable 502", () => {
    const error = toTypedTwilioError(
      new DOMException("This operation was aborted", "AbortError"),
    )
    expect(statusOf(error)).toBe(502)
  })

  test("a network failure (TypeError) is provider-unavailable 502", () => {
    expect(statusOf(toTypedTwilioError(new TypeError("fetch failed")))).toBe(
      502,
    )
  })

  test("Twilio 5xx and 429 are provider-unavailable 502", () => {
    expect(
      statusOf(toTypedTwilioError(new TwilioApiError(503, null, "x"))),
    ).toBe(502)
    expect(
      statusOf(toTypedTwilioError(new TwilioApiError(429, null, "x"))),
    ).toBe(502)
  })

  test("rejected credentials are TWILIO_AUTH_FAILED", () => {
    const error = toTypedTwilioError(new TwilioAuthError())
    expect((error as ChatbotXException).code).toBe(TWILIO_AUTH_FAILED)
  })

  test("an unrelated error passes through", () => {
    const original = new Error("boom")
    expect(toTypedTwilioError(original)).toBe(original)
  })
})
