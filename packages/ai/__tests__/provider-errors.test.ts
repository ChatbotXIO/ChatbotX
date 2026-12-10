import { APICallError, NoImageGeneratedError, RetryError } from "ai"
import { describe, expect, test } from "vitest"
import {
  contentRejectionOf,
  isBillingError,
  isInvalidApiKeyError,
  providerErrorFacts,
} from "../src/core/provider-errors"

const apiCallError = (statusCode: number, responseBody?: string) =>
  new APICallError({
    message: "provider rejected the request",
    url: "https://api.example.com/v1/embeddings",
    requestBodyValues: {},
    statusCode,
    responseBody,
  })

describe("isInvalidApiKeyError", () => {
  test.each([401, 403])("is true for a %i from the provider", (statusCode) => {
    expect(isInvalidApiKeyError(apiCallError(statusCode))).toBe(true)
  })

  test("is true for Gemini's 400 that names an invalid key", () => {
    const body = JSON.stringify({
      error: {
        code: 400,
        status: "INVALID_ARGUMENT",
        details: [{ reason: "API_KEY_INVALID" }],
      },
    })

    expect(isInvalidApiKeyError(apiCallError(400, body))).toBe(true)
  })

  test("is false, not a crash, when the response body is not a string", () => {
    const error = new APICallError({
      message: "provider rejected the request",
      url: "https://api.example.com/v1/responses",
      requestBodyValues: {},
      statusCode: 400,
      responseBody: { error: { code: "x" } } as never,
    })

    expect(isInvalidApiKeyError(error)).toBe(false)
  })

  test("is false for a 400 about anything else", () => {
    expect(
      isInvalidApiKeyError(apiCallError(400, '{"error":"bad input"}')),
    ).toBe(false)
  })

  test.each([429, 500, 503])("is false for a retryable %i", (statusCode) => {
    expect(isInvalidApiKeyError(apiCallError(statusCode))).toBe(false)
  })

  test("is false for errors that are not provider API calls", () => {
    expect(isInvalidApiKeyError(new Error("Incorrect API key"))).toBe(false)
    expect(isInvalidApiKeyError(undefined)).toBe(false)
  })
})

const billingBody = (error: Record<string, string>) =>
  JSON.stringify({ error: { message: "You have no credit", ...error } })

describe("isBillingError", () => {
  test.each([
    "credit_balance_exhausted",
    "organization_spend_limit_exceeded",
    "project_spend_limit_exceeded",
    "api_key_spend_limit_exceeded",
    "organization_usage_limit_exceeded",
    "insufficient_quota",
  ])("is true for a 429 whose code is %s", (code) => {
    expect(isBillingError(apiCallError(429, billingBody({ code })))).toBe(true)
  })

  test("is true for a 429 whose type is insufficient_quota", () => {
    expect(
      isBillingError(
        apiCallError(429, billingBody({ type: "insufficient_quota" })),
      ),
    ).toBe(true)
  })

  test("reads the parsed data the SDK keeps when the body is not text", () => {
    const error = new APICallError({
      data: { error: { code: "credit_balance_exhausted" } },
      message: "x",
      requestBodyValues: {},
      statusCode: 429,
      url: "https://api.example.com",
    })

    expect(isBillingError(error)).toBe(true)
  })

  test("a plain rate limit is not a billing problem", () => {
    expect(isBillingError(apiCallError(429))).toBe(false)
    expect(
      isBillingError(
        apiCallError(
          429,
          billingBody({ code: "slow_down", type: "rate_limit_error" }),
        ),
      ),
    ).toBe(false)
    expect(isBillingError(apiCallError(429, "not json"))).toBe(false)
  })

  test("only a 429 counts, and only a provider error", () => {
    expect(
      isBillingError(
        apiCallError(500, billingBody({ code: "insufficient_quota" })),
      ),
    ).toBe(false)
    expect(isBillingError(new Error("insufficient_quota"))).toBe(false)
  })
})

describe("providerErrorFacts", () => {
  test("gives the status and the provider's own code and type, never the body or the message", () => {
    const facts = providerErrorFacts(
      apiCallError(
        429,
        billingBody({
          code: "insufficient_quota",
          message: "key sk-secret",
          type: "billing",
        }),
      ),
    )

    expect(facts).toEqual({
      providerCode: "insufficient_quota",
      providerType: "billing",
      statusCode: 429,
    })
    expect(JSON.stringify(facts)).not.toContain("sk-secret")
  })

  test("finds the provider error under the wrappers that carry it as their cause", () => {
    const inner = apiCallError(429, billingBody({ code: "insufficient_quota" }))
    const wrapped = new Error("wrapped", {
      cause: new Error("again", { cause: inner }),
    })

    expect(providerErrorFacts(wrapped)).toMatchObject({
      providerCode: "insufficient_quota",
      statusCode: 429,
    })
  })

  test("looks through the SDK's RetryError (a retried 429), which has the last error and no cause", () => {
    const inner = apiCallError(429, billingBody({ code: "insufficient_quota" }))
    const retried = new RetryError({
      errors: [inner, inner, inner],
      message: "Failed after 3 attempts",
      reason: "maxRetriesExceeded",
    })

    expect(providerErrorFacts(retried)).toMatchObject({
      providerCode: "insufficient_quota",
      statusCode: 429,
    })
    expect(isBillingError(retried)).toBe(true)
  })

  test("a body without a code, a non-string code, or a non-provider error gives only what is known", () => {
    expect(
      providerErrorFacts(apiCallError(500, '{"error":{"code":42}}')),
    ).toEqual({
      statusCode: 500,
    })
    expect(providerErrorFacts(apiCallError(500, "<html>"))).toEqual({
      statusCode: 500,
    })
    expect(providerErrorFacts(new Error("x"))).toEqual({})
  })
})

describe("contentRejectionOf", () => {
  const openAiRefusal = (code: string) =>
    apiCallError(
      400,
      JSON.stringify({ error: { code, type: "image_generation_user_error" } }),
    )

  test.each([
    "moderation_blocked",
    "content_policy_violation",
  ])("reads OpenAI's %s as a refusal with no categories", (code) => {
    expect(contentRejectionOf(openAiRefusal(code))).toEqual({ categories: [] })
  })

  test("sees the refusal through a retry wrapper", () => {
    const wrapped = new RetryError({
      errors: [openAiRefusal("moderation_blocked")],
      message: "failed after retries",
      reason: "maxRetriesExceeded",
    })

    expect(contentRejectionOf(wrapped)).toEqual({ categories: [] })
  })

  test("does not call another 400 a refusal", () => {
    expect(
      contentRejectionOf(
        apiCallError(400, JSON.stringify({ error: { code: "invalid_value" } })),
      ),
    ).toBeNull()
  })

  const geminiNoImage = (google: Record<string, unknown>) =>
    new NoImageGeneratedError({
      calls: [{ images: [], providerMetadata: { google }, warnings: [] }],
      responses: [],
    } as ConstructorParameters<typeof NoImageGeneratedError>[0])

  test("lists the Gemini categories that were blocked or rated medium and up", () => {
    const error = geminiNoImage({
      finishReason: "IMAGE_SAFETY",
      safetyRatings: [
        { blocked: true, category: "HARM_CATEGORY_SEXUALLY_EXPLICIT" },
        { category: "HARM_CATEGORY_HARASSMENT", probability: "MEDIUM" },
        {
          category: "HARM_CATEGORY_DANGEROUS_CONTENT",
          probability: "NEGLIGIBLE",
        },
      ],
    })

    expect(contentRejectionOf(error)).toEqual({
      categories: [
        "HARM_CATEGORY_SEXUALLY_EXPLICIT",
        "HARM_CATEGORY_HARASSMENT",
      ],
    })
  })

  test("reads a Gemini prompt block reason as a refusal", () => {
    const error = geminiNoImage({
      finishReason: "PROHIBITED_CONTENT",
      promptFeedback: { blockReason: "PROHIBITED_CONTENT" },
    })

    expect(contentRejectionOf(error)).toEqual({ categories: [] })
  })

  test("is null for a Gemini answer that is empty for another reason", () => {
    expect(
      contentRejectionOf(
        geminiNoImage({
          finishReason: "STOP",
          promptFeedback: { blockReason: "BLOCK_REASON_UNSPECIFIED" },
        }),
      ),
    ).toBeNull()
  })
})
