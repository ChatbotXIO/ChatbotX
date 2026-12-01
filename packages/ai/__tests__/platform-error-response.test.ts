import type { PlatformLlmGrant } from "@chatbotx.io/business/ai-platform-credential"
import { APICallError, generateText } from "ai"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ warn: vi.fn() }))

vi.mock("../src/logger", () => ({
  logger: { warn: mocks.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock("@chatbotx.io/business/ai-platform-credential", async (original) => {
  const actual =
    await original<
      typeof import("@chatbotx.io/business/ai-platform-credential")
    >()
  return {
    ...actual,
    admitPlatformCall: () =>
      Promise.resolve({
        requestId: "req-1",
        settle: () => Promise.resolve(),
        release: () => Promise.resolve(),
      }),
  }
})

const { createAIModelInstance } = await import("../src/server/factory")
const { isInvalidApiKeyError } = await import("../src/core/provider-errors")
const { sanitizePlatformErrorBody, platformErrorMessage } = await import(
  "../src/server/platform-error-response"
)

type RuntimeAIIntegration = Parameters<typeof createAIModelInstance>[0]["model"]

const ORG = "org-PlatformSecret123"
const KEY_TAIL = "sk-proj-********************abcd"

const platformRow = (provider: PlatformLlmGrant["provider"]) =>
  ({
    id: "int-1",
    workspaceId: "ws-1",
    auth: { authType: "platformManaged" },
    credentialSource: "platform",
    platformGrant: {
      credentialKind: "agent",
      admissionKind: "llm",
      workspaceId: "ws-1",
      ownerId: "owner-1",
      provider,
      apiKey: "platform-real-key",
    },
  }) as unknown as RuntimeAIIntegration

const respond = (status: number, body: unknown, headers: HeadersInit = {}) =>
  vi.fn(
    async () =>
      new Response(typeof body === "string" ? body : JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json", ...headers },
      }),
  )

const failWith = async (
  provider: PlatformLlmGrant["provider"],
  fetchMock: ReturnType<typeof respond>,
) => {
  vi.stubGlobal("fetch", fetchMock)
  const model = createAIModelInstance({
    model: platformRow(provider),
    provider,
    modelId: "some-model",
  })
  const error = await generateText({
    model,
    prompt: "hi",
    maxRetries: 0,
  }).then(
    () => null,
    (caught: unknown) => caught,
  )
  expect(APICallError.isInstance(error)).toBe(true)
  return error as APICallError
}

beforeEach(() => {
  mocks.warn.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("platform key error responses", () => {
  test("OpenAI 429: the workspace-facing message hides the organization and limits", async () => {
    const error = await failWith(
      "openai",
      respond(
        429,
        {
          error: {
            message: `Rate limit reached for gpt-4o in organization ${ORG} on tokens per min (TPM): Limit 30000`,
            type: "tokens",
            param: null,
            code: "rate_limit_exceeded",
          },
        },
        { "retry-after": "7" },
      ),
    )
    const visible = JSON.stringify({
      message: error.message,
      body: error.responseBody,
      data: error.data,
    })
    expect(visible).not.toContain(ORG)
    expect(visible).not.toContain("30000")
    expect(error.message).toBe(platformErrorMessage(429))
    expect(error.statusCode).toBe(429)
    // Retry policy still works: status and headers are unchanged.
    expect(error.isRetryable).toBe(true)
    expect(error.responseHeaders?.["retry-after"]).toBe("7")
    // The provider's own text stays in the server log.
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        provider: "openai",
        status: 429,
        providerError: expect.stringContaining(ORG),
      }),
      "Platform AI provider returned an error",
    )
  })

  test("OpenAI 401: the masked key tail never reaches the error", async () => {
    const error = await failWith(
      "openai",
      respond(401, {
        error: {
          message: `Incorrect API key provided: ${KEY_TAIL}.`,
          type: "invalid_request_error",
          code: "invalid_api_key",
        },
      }),
    )
    expect(`${error.message} ${error.responseBody}`).not.toContain("abcd")
    expect(isInvalidApiKeyError(error)).toBe(true)
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain(
      "platform-real-key",
    )
  })

  test("Gemini 400 API_KEY_INVALID is still recognized as an invalid key", async () => {
    const error = await failWith(
      "gemini",
      respond(400, {
        error: {
          code: 400,
          message: `API key not valid for project ${ORG}. Please pass a valid API key.`,
          status: "INVALID_ARGUMENT",
          details: [
            {
              "@type": "type.googleapis.com/google.rpc.ErrorInfo",
              reason: "API_KEY_INVALID",
              domain: "googleapis.com",
              metadata: { service: "generativelanguage.googleapis.com" },
            },
          ],
        },
      }),
    )
    expect(isInvalidApiKeyError(error)).toBe(true)
    expect(`${error.message} ${error.responseBody}`).not.toContain(ORG)
  })

  test("a plain Gemini 400 is not mistaken for an invalid key", async () => {
    const error = await failWith(
      "gemini",
      respond(400, {
        error: {
          code: 400,
          message: "Unable to process input image.",
          status: "INVALID_ARGUMENT",
        },
      }),
    )
    expect(isInvalidApiKeyError(error)).toBe(false)
  })

  test("Anthropic and OpenRouter bodies lose message, request id and upstream metadata", async () => {
    const anthropic = await failWith(
      "claude",
      respond(529, {
        type: "error",
        error: { type: "overloaded_error", message: `busy for ${ORG}` },
        request_id: "req_secret",
      }),
    )
    expect(anthropic.isRetryable).toBe(true)
    expect(anthropic.responseBody).not.toContain("req_secret")
    expect(anthropic.responseBody).not.toContain(ORG)
    expect(anthropic.responseBody).toContain("overloaded_error")

    const openrouter = await failWith(
      "openrouter",
      respond(402, {
        error: {
          code: 402,
          message: "Insufficient credits",
          metadata: { raw: `upstream says ${ORG}`, provider_name: "OpenAI" },
        },
      }),
    )
    expect(openrouter.statusCode).toBe(402)
    expect(openrouter.responseBody).not.toContain(ORG)
    expect(openrouter.responseBody).not.toContain("provider_name")
  })

  test("a non-JSON error body still yields a generic JSON error", async () => {
    const error = await failWith(
      "deepseek",
      respond(502, `<html>bad gateway for ${ORG}</html>`, {
        "content-type": "text/html",
      }),
    )
    expect(error.statusCode).toBe(502)
    expect(error.isRetryable).toBe(true)
    expect(`${error.message} ${error.responseBody}`).not.toContain(ORG)
  })

  test("successful responses are passed through untouched", async () => {
    const body = {
      id: "r",
      object: "chat.completion",
      created: 1,
      model: "m",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "hello" },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }
    vi.stubGlobal("fetch", respond(200, body))
    const model = createAIModelInstance({
      model: platformRow("deepseek"),
      provider: "deepseek",
      modelId: "some-model",
    })
    const result = await generateText({ model, prompt: "hi", maxRetries: 0 })
    expect(result.text).toBe("hello")
    expect(mocks.warn).not.toHaveBeenCalled()
  })
})

describe("sanitizePlatformErrorBody", () => {
  test("drops free text, keeps identifiers", () => {
    const out = JSON.parse(
      sanitizePlatformErrorBody(
        JSON.stringify({
          error: {
            message: "secret text",
            type: "some type with spaces",
            code: "rate_limit_exceeded",
            param: "x",
          },
          extra: "x",
        }),
        429,
      ),
    )
    expect(out).toEqual({
      error: {
        code: "rate_limit_exceeded",
        message: platformErrorMessage(429),
      },
    })
  })

  test("falls back to a generic error for anything that is not an object", () => {
    for (const body of ["", "null", "[1,2]", "plain text", '"str"']) {
      expect(JSON.parse(sanitizePlatformErrorBody(body, 500))).toEqual({
        error: { message: platformErrorMessage(500) },
      })
    }
  })

  test("bounds nesting and details", () => {
    let nested: Record<string, unknown> = { code: "deep" }
    for (let i = 0; i < 20; i++) {
      nested = { error: nested }
    }
    expect(() =>
      sanitizePlatformErrorBody(JSON.stringify(nested), 500),
    ).not.toThrow()
    const out = JSON.parse(
      sanitizePlatformErrorBody(
        JSON.stringify({
          error: {
            details: Array.from({ length: 50 }, () => ({ reason: "r" })),
          },
        }),
        400,
      ),
    )
    expect(out.error.details).toHaveLength(5)
  })
})
