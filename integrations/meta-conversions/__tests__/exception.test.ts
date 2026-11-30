import { describe, expect, test } from "vitest"
import {
  isOutcomeUnknownError,
  isRetryableMetaConversionsStatus,
  MetaConversionsException,
} from "../src/exception"

describe("Meta Conversions error classification", () => {
  test("classifies only retry-safe HTTP statuses as retryable", () => {
    expect(isRetryableMetaConversionsStatus(408)).toBe(true)
    expect(isRetryableMetaConversionsStatus(409)).toBe(true)
    expect(isRetryableMetaConversionsStatus(429)).toBe(true)
    expect(isRetryableMetaConversionsStatus(500)).toBe(true)
    expect(isRetryableMetaConversionsStatus(504)).toBe(true)
    expect(isRetryableMetaConversionsStatus(400)).toBe(false)
    expect(isRetryableMetaConversionsStatus(403)).toBe(false)
  })

  test("stores retryable classification on the typed exception", () => {
    const retryableError = new MetaConversionsException({
      httpStatusCode: 429,
      message: "Rate limited",
    })
    const terminalError = new MetaConversionsException({
      httpStatusCode: 400,
      message: "Invalid parameter",
    })

    expect(retryableError.retryable).toBe(true)
    expect(terminalError.retryable).toBe(false)
  })
})

describe("isOutcomeUnknownError", () => {
  const source = { httpStatusCode: 400, message: "x" }

  test("a transport failure with no HTTP answer is unknown", () => {
    expect(
      isOutcomeUnknownError(
        new MetaConversionsException(source, false, new Error("timed out")),
      ),
    ).toBe(true)
  })

  test("an HTTP error response is a definite failure", () => {
    const httpError = Object.assign(new Error("HTTP 503"), {
      response: { status: 503 },
    })
    expect(
      isOutcomeUnknownError(
        new MetaConversionsException({ httpStatusCode: 503 }, true, httpError),
      ),
    ).toBe(false)
  })

  test("an error without a transport failure behind it, or a foreign error, is not unknown", () => {
    expect(isOutcomeUnknownError(new MetaConversionsException(source))).toBe(
      false,
    )
    expect(isOutcomeUnknownError(new Error("x"))).toBe(false)
  })
})
