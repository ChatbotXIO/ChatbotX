import { AiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { APICallError, streamText, wrapLanguageModel } from "ai"
import { MockLanguageModelV4 } from "ai/test"
import { beforeEach, describe, expect, test, vi } from "vitest"

const logger = vi.hoisted(() => ({
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}))
vi.mock("../src/logger", () => ({ logger }))

const { createPlatformLanguageMiddleware, mediaTokenUsage } = await import(
  "../src/server/platform/middleware"
)

describe("media usage normalization", () => {
  test("does not reinterpret duration or token details as totals", () => {
    expect(mediaTokenUsage({ type: "duration", seconds: 60 })).toEqual({})
    expect(
      mediaTokenUsage({ input_token_details: { audio_tokens: 10 } }),
    ).toEqual({})
  })

  test("preserves a partial count and explicit zero without inventing output", () => {
    expect(mediaTokenUsage({ input_tokens: 0 })).toEqual({ inputTokens: 0 })
    expect(mediaTokenUsage({ outputTokens: 40 })).toEqual({ outputTokens: 40 })
  })

  test.each([
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    "12",
  ])("rejects invalid counts: %s", (count) => {
    expect(mediaTokenUsage({ input_tokens: count, output_tokens: 10 })).toEqual(
      {},
    )
  })
})

const usage = (input: number, output: number) => ({
  inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: output, text: output, reasoning: 0 },
})

const generated = (input = 10, output = 5) => ({
  content: [{ type: "text" as const, text: "hi" }],
  finishReason: { unified: "stop" as const, raw: "stop" },
  usage: usage(input, output),
  warnings: [],
})

type Part = Record<string, unknown> & { type: string }

const finish = (unified: string, input = 10, output = 5): Part => ({
  type: "finish",
  finishReason: { unified, raw: unified },
  usage: usage(input, output),
})

const textParts: Part[] = [
  { type: "stream-start", warnings: [] },
  { type: "text-start", id: "1" },
  { type: "text-delta", id: "1", delta: "hello" },
  { type: "text-end", id: "1" },
]

const streamOf = (parts: Part[], throwAfter?: Error) =>
  new ReadableStream({
    start(controller) {
      for (const part of parts) {
        controller.enqueue(part)
      }
      if (throwAfter) {
        controller.error(throwAfter)
      } else {
        controller.close()
      }
    },
  })

const secretError = () =>
  new APICallError({
    message:
      "Incorrect API key provided: sk-proj-abc123. Organization org-SECRET",
    url: "https://api.openai.com/v1/responses?key=sk-leak",
    requestBodyValues: { input: "customer text" },
    statusCode: 401,
    responseBody: JSON.stringify({
      error: {
        message: "Incorrect API key provided: sk-proj-abc123 org-SECRET",
        type: "invalid_request_error",
        code: "invalid_api_key",
      },
    }),
    isRetryable: false,
  })

const billing = () => ({
  assertCanStart: vi.fn(async () => undefined),
  charge: vi.fn(async () => undefined),
})

const context = { workspaceId: "ws-1", provider: "openai", model: "gpt-mini" }

const wrap = (model: MockLanguageModelV4, bill: ReturnType<typeof billing>) =>
  wrapLanguageModel({
    model,
    middleware: createPlatformLanguageMiddleware({ billing: bill, context }),
  })

const callOptions = { prompt: [] }
const LEAKED_KEY = /sk-|org-SECRET/
const LEAKED_REQUEST = /sk-|org-SECRET|customer text/

const readAll = async (stream: ReadableStream<unknown>) => {
  const parts: unknown[] = []
  const reader = stream.getReader()
  for (;;) {
    const next = await reader.read()
    if (next.done) {
      return parts
    }
    parts.push(next.value)
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("createPlatformLanguageMiddleware: generate", () => {
  test("two tool steps on one model: credits checked once, charged twice", async () => {
    const bill = billing()
    const model = wrap(
      new MockLanguageModelV4({
        doGenerate: vi
          .fn()
          .mockResolvedValueOnce(generated(100, 20))
          .mockResolvedValueOnce(generated(150, 30)),
      }),
      bill,
    )

    await model.doGenerate(callOptions)
    await model.doGenerate(callOptions)

    expect(bill.assertCanStart).toHaveBeenCalledTimes(1)
    expect(bill.charge).toHaveBeenCalledTimes(2)
    expect(bill.charge).toHaveBeenNthCalledWith(1, {
      cacheRead: 0,
      cacheWrite: 0,
      inputTokens: 100,
      outputTokens: 20,
    })
    expect(bill.charge).toHaveBeenNthCalledWith(2, {
      cacheRead: 0,
      cacheWrite: 0,
      inputTokens: 150,
      outputTokens: 30,
    })
  })

  test("no credits: refused before the provider is called", async () => {
    const bill = billing()
    bill.assertCanStart.mockRejectedValue(
      new AiPlatformError("creditsExhausted"),
    )
    const doGenerate = vi.fn()
    const model = wrap(new MockLanguageModelV4({ doGenerate }), bill)

    await expect(model.doGenerate(callOptions)).rejects.toMatchObject({
      reason: "creditsExhausted",
    })
    await expect(model.doGenerate(callOptions)).rejects.toMatchObject({
      reason: "creditsExhausted",
    })
    expect(doGenerate).not.toHaveBeenCalled()
    expect(bill.assertCanStart).toHaveBeenCalledTimes(1)
  })

  test("a failed generate is not charged and its error is masked", async () => {
    const bill = billing()
    const model = wrap(
      new MockLanguageModelV4({
        doGenerate: vi.fn().mockRejectedValue(secretError()),
      }),
      bill,
    )

    const error = await model.doGenerate(callOptions).catch((e) => e)

    expect(bill.charge).not.toHaveBeenCalled()
    expect(APICallError.isInstance(error)).toBe(true)
    expect(JSON.stringify({ ...error, message: error.message })).not.toMatch(
      LEAKED_REQUEST,
    )
    expect(error.statusCode).toBe(401)
  })

  test("a charge that fails (database) still returns the result, logged", async () => {
    const bill = billing()
    bill.charge.mockRejectedValue(new Error("db down"))
    const model = wrap(
      new MockLanguageModelV4({ doGenerate: async () => generated() }),
      bill,
    )

    const result = await model.doGenerate(callOptions)

    expect(result.content).toEqual([{ type: "text", text: "hi" }])
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-1", inputTokens: 10 }),
      expect.any(String),
    )
  })
})

describe("createPlatformLanguageMiddleware: stream", () => {
  test.each([
    1, 2,
  ])("a stream is charged once for %i finish events", async (count) => {
    const bill = billing()
    const model = wrap(
      new MockLanguageModelV4({
        doStream: async () => ({
          stream: streamOf([
            ...textParts,
            ...Array.from({ length: count }, () => finish("stop", 12, 7)),
          ]),
        }),
      }),
      bill,
    )

    const { stream } = await model.doStream(callOptions)
    await readAll(stream)

    expect(bill.charge).toHaveBeenCalledTimes(1)
    expect(bill.charge).toHaveBeenCalledWith({
      cacheRead: 0,
      cacheWrite: 0,
      inputTokens: 12,
      outputTokens: 7,
    })
  })

  test("an error part followed by finish(error) is not charged, error masked", async () => {
    const bill = billing()
    const model = wrap(
      new MockLanguageModelV4({
        doStream: async () => ({
          stream: streamOf([
            ...textParts,
            { type: "error", error: secretError() },
            finish("error"),
          ]),
        }),
      }),
      bill,
    )

    const { stream } = await model.doStream(callOptions)
    const parts = (await readAll(stream)) as Part[]

    expect(bill.charge).not.toHaveBeenCalled()
    const errorPart = parts.find((part) => part.type === "error")
    expect(String((errorPart?.error as Error).message)).not.toMatch(LEAKED_KEY)
  })

  test("a throw mid-stream is not charged and ends with the masked error", async () => {
    const bill = billing()
    const model = wrap(
      new MockLanguageModelV4({
        doStream: async () => ({
          stream: streamOf(textParts, secretError()),
        }),
      }),
      bill,
    )

    const { stream } = await model.doStream(callOptions)
    const error = await readAll(stream).catch((e) => e)

    expect(bill.charge).not.toHaveBeenCalled()
    expect(APICallError.isInstance(error)).toBe(true)
    expect(error.message).not.toMatch(LEAKED_KEY)
  })

  test("a finish cut by the token limit (length) is still charged", async () => {
    const bill = billing()
    const model = wrap(
      new MockLanguageModelV4({
        doStream: async () => ({
          stream: streamOf([...textParts, finish("length")]),
        }),
      }),
      bill,
    )

    const { stream } = await model.doStream(callOptions)
    await readAll(stream)

    expect(bill.charge).toHaveBeenCalledTimes(1)
  })

  test("a consumer cancel before finish is not charged and cancels the provider stream", async () => {
    const bill = billing()
    const cancel = vi.fn()
    const model = wrap(
      new MockLanguageModelV4({
        doStream: async () => ({
          stream: new ReadableStream({
            start(controller) {
              for (const part of textParts) {
                controller.enqueue(part)
              }
            },
            cancel,
          }),
        }),
      }),
      bill,
    )

    const { stream } = await model.doStream(callOptions)
    const reader = stream.getReader()
    await reader.read()
    await reader.cancel("user left")

    expect(bill.charge).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalled()
  })

  test("a failure opening the stream is masked and not charged", async () => {
    const bill = billing()
    const model = wrap(
      new MockLanguageModelV4({
        doStream: vi.fn().mockRejectedValue(secretError()),
      }),
      bill,
    )

    const error = await model.doStream(callOptions).catch((e) => e)

    expect(bill.charge).not.toHaveBeenCalled()
    expect(error.message).not.toMatch(LEAKED_KEY)
  })

  test("a charge that fails still lets the stream complete", async () => {
    const bill = billing()
    bill.charge.mockRejectedValue(new Error("db down"))
    const model = wrap(
      new MockLanguageModelV4({
        doStream: async () => ({
          stream: streamOf([...textParts, finish("stop")]),
        }),
      }),
      bill,
    )

    const result = streamText({ model, prompt: "hi", maxRetries: 0 })

    expect(await result.text).toBe("hello")
    expect(logger.error).toHaveBeenCalled()
  })

  test("streamText surfaces a credits refusal as the AiPlatformError itself", async () => {
    const bill = billing()
    bill.assertCanStart.mockRejectedValue(
      new AiPlatformError("creditsExhausted"),
    )
    const doStream = vi.fn()
    let streamError: unknown
    const result = streamText({
      model: wrap(new MockLanguageModelV4({ doStream }), bill),
      prompt: "hi",
      onError: ({ error }) => {
        streamError = error
      },
    })

    await result.consumeStream()

    expect(doStream).not.toHaveBeenCalled()
    expect(streamError).toBeInstanceOf(AiPlatformError)
  })
})
