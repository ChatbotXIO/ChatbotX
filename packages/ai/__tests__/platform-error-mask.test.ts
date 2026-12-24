import { AiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { APICallError } from "ai"
import { describe, expect, test, vi } from "vitest"
import {
  isBillingError,
  isInvalidApiKeyError,
} from "../src/core/provider-errors"

const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn() }))
vi.mock("../src/logger", () => ({ logger }))

const { maskPlatformError } = await import("../src/server/platform/error-mask")

const context = { workspaceId: "ws-1", provider: "openai", model: "gpt-mini" }

const apiError = (props: {
  statusCode: number
  body: unknown
  headers?: Record<string, string>
  isRetryable?: boolean
}) =>
  new APICallError({
    message: "Incorrect API key provided: sk-proj-abc123 (org-SECRET, proj_X)",
    url: "https://generativelanguage.googleapis.com/v1/models?key=AIzaLEAK",
    requestBodyValues: { contents: "customer text" },
    statusCode: props.statusCode,
    responseHeaders: props.headers,
    responseBody: JSON.stringify(props.body),
    isRetryable: props.isRetryable ?? false,
  })

const SECRET = /sk-proj|org-SECRET|proj_X|AIzaLEAK|customer text|Incorrect/

const masked = (error: unknown) =>
  maskPlatformError(error, context) as APICallError

describe("maskPlatformError", () => {
  test("hides the provider's message, url query, request and body text", () => {
    const error = masked(
      apiError({
        statusCode: 401,
        body: {
          error: {
            message: "Incorrect API key provided: sk-proj-abc123 org-SECRET",
            type: "invalid_request_error",
            code: "invalid_api_key",
          },
        },
      }),
    )

    expect(APICallError.isInstance(error)).toBe(true)
    expect(error.message).toBe(
      "AI Platform provider request failed (HTTP 401).",
    )
    expect(
      JSON.stringify({
        message: error.message,
        url: error.url,
        body: error.responseBody,
        request: error.requestBodyValues,
      }),
    ).not.toMatch(SECRET)
    expect(logger.warn).toHaveBeenCalled()
  })

  test("isInvalidApiKeyError still answers true for a 401", () => {
    const error = masked(
      apiError({ statusCode: 401, body: {}, isRetryable: true }),
    )
    expect(isInvalidApiKeyError(error)).toBe(true)
    expect(error.isRetryable).toBe(false)
  })

  test("isInvalidApiKeyError still answers true for Gemini's 400 API_KEY_INVALID", () => {
    const error = masked(
      apiError({
        statusCode: 400,
        body: {
          error: {
            code: 400,
            message: "API key not valid. Please pass a valid API key. AIzaLEAK",
            status: "INVALID_ARGUMENT",
            details: [{ reason: "API_KEY_INVALID", domain: "googleapis.com" }],
          },
        },
      }),
    )

    expect(isInvalidApiKeyError(error)).toBe(true)
    expect(error.responseBody).not.toMatch(SECRET)
  })

  test.each([
    "insufficient_quota",
    "credit_balance_exhausted",
  ])("stops SDK retries for wrapped billing refusal %s", (code) => {
    const error = masked(
      new Error("wrapped", {
        cause: apiError({
          statusCode: 429,
          body: {
            error: {
              message: "You exceeded your current quota (org-SECRET)",
              code,
            },
          },
          headers: { "Retry-After": "20", "openai-organization": "org-SECRET" },
          isRetryable: true,
        }),
      }),
    )

    expect(isBillingError(error)).toBe(true)
    expect(error.isRetryable).toBe(false)
    expect(logger.warn).toHaveBeenLastCalledWith(
      expect.objectContaining({ isRetryable: false }),
      expect.any(String),
    )
    expect(error.responseHeaders).toEqual({ "Retry-After": "20" })
  })

  test.each([
    429, 503,
  ])("keeps SDK retry for transient HTTP %i", (statusCode) => {
    const error = masked(
      apiError({
        statusCode,
        body: { error: { code: "rate_limit_exceeded" } },
        isRetryable: true,
      }),
    )
    expect(error.isRetryable).toBe(true)
  })

  test("keeps refusals and replaces aborts with clean cancellation signals", () => {
    const refusal = new AiPlatformError("creditsExhausted")
    const abort = new DOMException("aborted", "AbortError")

    expect(maskPlatformError(refusal, context)).toBe(refusal)
    expect(maskPlatformError(abort, context)).toMatchObject({
      name: "AbortError",
    })
    expect(
      maskPlatformError(
        new DOMException("org-SECRET", "TimeoutError"),
        context,
      ),
    ).toMatchObject({
      name: "TimeoutError",
      message: expect.not.stringMatching(SECRET),
    })
  })

  test("only diagnostic metadata survives nested SDK failures and log serialization", async () => {
    const { getChildLogger, default: base } = await import(
      "@chatbotx.io/logger"
    )
    const output: string[] = []
    const real = getChildLogger("platform-test")
    real.level = "warn"
    const symbol = Object.getOwnPropertySymbols(base).find(
      (key) => key.description === "pino.stream",
    )
    if (!symbol) {
      throw new Error("Missing pino output stream")
    }
    const stream = Reflect.get(real, symbol)
    const sink = vi.spyOn(stream, "write").mockImplementation((line) => {
      output.push(String(line))
      return true
    })
    try {
      logger.warn.mockImplementationOnce((facts, message) =>
        real.warn(facts, message),
      )
      const clean = masked(
        new Error("org-SECRET", {
          cause: apiError({
            statusCode: 429,
            isRetryable: true,
            headers: {
              "x-request-id": "req_1234567890",
              "retry-after": "org-SECRET",
            },
            body: {
              error: {
                code: "org-SECRET",
                type: "sk-proj",
                details: [{ reason: "customer text" }],
              },
            },
          }),
        }),
      )
      expect(JSON.stringify(clean)).not.toMatch(SECRET)
      expect(output.join("")).toContain("req_1234567890")
      expect(output.join("")).not.toMatch(SECRET)
    } finally {
      sink.mockRestore()
    }
  })

  test("any other error becomes a generic one", () => {
    const error = maskPlatformError(
      new TypeError("fetch failed https://x?key=AIzaLEAK"),
      context,
    ) as Error

    expect(error.message).toBe("AI Platform provider request failed.")
  })
})
