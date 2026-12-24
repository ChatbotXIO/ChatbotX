import { createGoogle } from "@ai-sdk/google"
import { AiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { APICallError, generateText, streamText, wrapLanguageModel } from "ai"
import { MockLanguageModelV4 } from "ai/test"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { billing } from "./fixtures/platform-runtime"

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
  ])("preserves valid output when input is invalid: %s", (count) => {
    expect(mediaTokenUsage({ input_tokens: count, output_tokens: 10 })).toEqual(
      { outputTokens: 10 },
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

const textParts = [
  { type: "stream-start" as const, warnings: [] },
  { type: "text-start" as const, id: "1" },
  { type: "text-delta" as const, id: "1", delta: "hello" },
  { type: "text-end" as const, id: "1" },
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

const context = { workspaceId: "ws-1", provider: "openai", model: "gpt-mini" }

const wrap = (
  model: Parameters<typeof wrapLanguageModel>[0]["model"],
  bill: ReturnType<typeof billing>,
  provider = context.provider,
) =>
  wrapLanguageModel({
    model,
    middleware: createPlatformLanguageMiddleware({
      billing: bill,
      context: { ...context, provider },
    }),
  })

const callOptions = { prompt: [] }
const filePart = (data: Uint8Array | string) => ({
  type: "file" as const,
  mediaType: "image/png",
  data: { type: "data" as const, data },
})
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

describe("Gemini billing metadata", () => {
  const version = "gemini-3.6-flash"
  const raw = {
    type: "raw",
    rawValue: { modelVersion: version, private: "customer text" },
  }

  test.each([
    "generate",
    "stream",
  ])("records the served model through the Google SDK for %s", async (mode) => {
    const bill = billing()
    const payload = JSON.stringify({
      responseId: "gemini-request",
      modelVersion: version,
      candidates: [
        {
          index: 0,
          content: { role: "model", parts: [{ text: "hello" }] },
          finishReason: "STOP",
        },
      ],
      usageMetadata: {
        promptTokenCount: 10,
        candidatesTokenCount: 2,
        thoughtsTokenCount: 3,
        totalTokenCount: 15,
      },
    })
    const streaming = mode === "stream"
    const fetch = vi.fn(
      async () =>
        new Response(streaming ? `data: ${payload}\n\n` : payload, {
          headers: {
            "Content-Type": streaming
              ? "text/event-stream"
              : "application/json",
          },
        }),
    )
    const google = createGoogle({ apiKey: "test", fetch })
    const model = wrap(google("gemini-3.5-flash"), bill, "gemini")
    if (streaming) {
      const parts = await readAll((await model.doStream(callOptions)).stream)
      expect(parts).not.toContainEqual(expect.objectContaining({ type: "raw" }))
      expect(parts).toContainEqual(
        expect.objectContaining({ type: "text-delta", delta: "hello" }),
      )
    } else {
      await model.doGenerate(callOptions)
    }
    expect(fetch).toHaveBeenCalledOnce()
    expect(bill.complete).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        providerRequestId: "gemini-request",
        responseModel: version,
      }),
    )
    expect(bill.charge).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        inputTokens: 10,
        outputTokens: 5,
        responseModel: version,
      }),
    )
  })

  test.each([
    { provider: "gemini", body: {}, modelId: undefined, expected: undefined },
    {
      provider: "gemini",
      body: { modelVersion: "customer text" },
      modelId: undefined,
      expected: undefined,
    },
    {
      provider: "gemini",
      body: raw.rawValue,
      modelId: "sdk-model",
      expected: "sdk-model",
    },
    {
      provider: "openai",
      body: raw.rawValue,
      modelId: undefined,
      expected: undefined,
    },
  ])("respects normalized metadata and ignores invalid or unrelated bodies ($provider, $expected)", async ({
    provider,
    body,
    modelId,
    expected,
  }) => {
    const bill = billing()
    const model = wrap(
      new MockLanguageModelV4({
        doGenerate: async () => ({
          ...generated(),
          response: { body, modelId },
        }),
      }),
      bill,
      provider,
    )
    await model.doGenerate(callOptions)
    expect(bill.complete.mock.calls[0]?.[0].responseModel).toBe(expected)
    expect(bill.charge).toHaveBeenCalledOnce()
    expect(JSON.stringify(bill.complete.mock.calls)).not.toContain(
      "customer text",
    )
  })

  test("preserves explicitly requested raw chunks and prefers normalized stream metadata", async () => {
    const bill = billing()
    const parts = [
      raw,
      { type: "response-metadata", modelId: "sdk-model" },
      ...textParts,
      finish("stop"),
    ]
    const model = wrap(
      new MockLanguageModelV4({
        doStream: async () => ({ stream: streamOf(parts) }),
      }),
      bill,
      "gemini",
    )
    const { stream } = await model.doStream({
      ...callOptions,
      includeRawChunks: true,
    })
    expect(await readAll(stream)).toEqual(parts)
    expect(bill.complete.mock.calls[0]?.[0].responseModel).toBe("sdk-model")
  })

  test("consecutive raw events preserve the version on error without leaking provider data", async () => {
    const bill = billing()
    const model = wrap(
      new MockLanguageModelV4({
        doStream: async () => ({
          stream: streamOf([
            { type: "response-metadata", id: "request" },
            { type: "raw", rawValue: null },
            raw,
            { type: "error", error: secretError() },
          ]),
        }),
      }),
      bill,
      "gemini",
    )
    const parts = await readAll((await model.doStream(callOptions)).stream)
    expect(parts).toEqual([
      expect.objectContaining({ type: "response-metadata" }),
      expect.objectContaining({ type: "error" }),
    ])
    expect(JSON.stringify([parts, bill.complete.mock.calls])).not.toMatch(
      LEAKED_REQUEST,
    )
    expect(bill.complete).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        providerOutcome: "error",
        providerRequestId: "request",
        responseModel: version,
      }),
    )
    expect(bill.charge).not.toHaveBeenCalled()
  })

  test("cancellation after a raw event keeps the version local to that call", async () => {
    const bill = billing()
    const cancel = vi.fn()
    const doStream = vi
      .fn()
      .mockResolvedValueOnce({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue(raw)
            controller.enqueue(textParts[0])
          },
          cancel,
        }),
      })
      .mockResolvedValueOnce({ stream: streamOf([finish("stop")]) })
    const model = wrap(new MockLanguageModelV4({ doStream }), bill, "gemini")
    const reader = (await model.doStream(callOptions)).stream.getReader()
    expect((await reader.read()).value).toEqual(textParts[0])
    await reader.cancel()
    expect(cancel).toHaveBeenCalledOnce()
    expect(bill.complete).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        providerOutcome: "cancelled",
        responseModel: version,
      }),
    )
    expect(bill.charge).not.toHaveBeenCalled()
    await readAll((await model.doStream(callOptions)).stream)
    expect(bill.complete.mock.calls[1]?.[0].responseModel).toBeUndefined()
    expect(bill.charge).toHaveBeenCalledOnce()
  })
})

describe("createPlatformLanguageMiddleware: generate", () => {
  test("independent batches recheck credits before each provider call", async () => {
    const bill = billing()
    const doGenerate = vi.fn().mockResolvedValue(generated(10, 5))
    const model = wrapLanguageModel({
      model: new MockLanguageModelV4({ doGenerate }),
      middleware: createPlatformLanguageMiddleware({
        billing: bill,
        context,
      }),
    })

    await model.doGenerate(callOptions)
    bill.assertCanStart.mockRejectedValue(
      new AiPlatformError("creditsExhausted"),
    )
    await expect(model.doGenerate(callOptions)).rejects.toMatchObject({
      reason: "creditsExhausted",
    })
    expect(bill.assertCanStart).toHaveBeenCalledTimes(2)
    expect(doGenerate).toHaveBeenCalledTimes(1)
    expect(bill.charge).toHaveBeenCalledTimes(1)
  })

  test("two tool steps on one model: check credits and charge twice", async () => {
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

    expect(bill.assertCanStart).toHaveBeenCalledTimes(2)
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

  test.each([
    "insufficient_quota",
    "credit_balance_exhausted",
  ])("streamText dispatches once for %s", async (code) => {
    const bill = billing()
    const doStream = vi.fn().mockRejectedValue(
      new APICallError({
        message: "Quota exhausted",
        statusCode: 429,
        url: "",
        requestBodyValues: {},
        responseBody: JSON.stringify({ error: { code } }),
      }),
    )
    const result = streamText({
      model: wrap(new MockLanguageModelV4({ doStream }), bill),
      prompt: "hello",
      onError: vi.fn(),
    })
    await result.consumeStream()
    expect(doStream).toHaveBeenCalledOnce()
    expect(bill.assertCanStart).toHaveBeenCalledOnce()
    expect(bill.charge).not.toHaveBeenCalled()
  })

  test("limits the final prompt and caps generation before dispatch", async () => {
    const bill = billing()
    const doGenerate = vi.fn().mockResolvedValue(generated())
    const model = wrap(new MockLanguageModelV4({ doGenerate }), bill)
    await expect(
      model.doGenerate({
        prompt: [{ role: "system", content: "x".repeat(131_073) }],
      }),
    ).rejects.toMatchObject({ reason: "requestTooLarge" })
    expect(bill.assertCanStart).not.toHaveBeenCalled()
    await model.doGenerate({ prompt: [], maxOutputTokens: 100_000 })
    expect(doGenerate).toHaveBeenCalledWith(
      expect.objectContaining({ maxOutputTokens: 16_384 }),
    )
  })

  test.each([
    "Buffer",
    "Uint8Array",
    "base64",
  ] as const)("Analyze Image sends a 100 KiB %s through the SDK and charges once", async (encoding) => {
    const bill = billing()
    const doGenerate = vi.fn().mockResolvedValue(generated())
    const model = wrap(new MockLanguageModelV4({ doGenerate }), bill)
    const image = Buffer.alloc(100 * 1024, 1)
    const formats = {
      Buffer: image,
      Uint8Array: new Uint8Array(image),
      base64: image.toString("base64"),
    }
    const data = formats[encoding]
    await generateText({
      model,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Describe the image." },
            { type: "file", mediaType: "image/png", data },
          ],
        },
      ],
      maxRetries: 0,
    })
    expect(doGenerate).toHaveBeenCalledTimes(1)
    expect(doGenerate.mock.calls[0][0].prompt[0].content[1].data.data).toBe(
      data,
    )
    expect(bill.charge).toHaveBeenCalledTimes(1)
  })

  test("measures binary bytes across the prompt and tool results before admission", async () => {
    const bill = billing()
    const doGenerate = vi.fn().mockResolvedValue(generated())
    const model = wrap(new MockLanguageModelV4({ doGenerate }), bill)
    // Reuse one buffer so the boundary test only allocates 2.5 MiB.
    const image = Buffer.alloc(2560 * 1024)
    const serialize = vi.spyOn(image, "toJSON").mockImplementation(() => {
      throw new Error("The size check must not expand a Buffer into JSON")
    })
    const files = Array.from({ length: 10 }, () => filePart(image))
    await expect(
      model.doGenerate({
        prompt: [
          { role: "user", content: files },
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId: "tool-1",
                toolName: "photo",
                output: { type: "content", value: [filePart("AQ==")] },
              },
            ],
          },
        ],
      }),
    ).rejects.toMatchObject({ reason: "requestTooLarge" })
    expect(bill.assertCanStart).not.toHaveBeenCalled()
    await model.doGenerate({ prompt: [{ role: "user", content: files }] })
    expect(doGenerate).toHaveBeenCalledTimes(1)
    expect(serialize).not.toHaveBeenCalled()
  })

  test("rejects a seventeenth inline file and keeps file-like tool arguments in the text budget", async () => {
    const bill = billing()
    const model = wrap(new MockLanguageModelV4(), bill)
    const files = Array.from({ length: 17 }, () => filePart("AQ=="))
    await expect(
      model.doGenerate({ prompt: [{ role: "user", content: files }] }),
    ).rejects.toMatchObject({ reason: "requestTooLarge" })
    await expect(
      model.doGenerate({
        prompt: [
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "tool-1",
                toolName: "photo",
                input: filePart("A".repeat(131_072)),
              },
            ],
          },
        ],
      }),
    ).rejects.toMatchObject({ reason: "requestTooLarge" })
    expect(bill.assertCanStart).not.toHaveBeenCalled()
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
    expect(bill.assertCanStart).toHaveBeenCalledTimes(2)
  })

  test("a failed generate is not charged and its error is masked", async () => {
    const bill = billing()
    const model = wrap(
      new MockLanguageModelV4({
        doGenerate: vi.fn().mockRejectedValue(secretError()),
      }),
      bill,
    )

    const error = await Promise.resolve(model.doGenerate(callOptions)).catch(
      (e) => e,
    )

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

  test.each([
    "interrupted",
    "other",
  ])("a synthetic %s finish with counters is insufficient for billing", async (unified) => {
    const bill = billing()
    const model = wrap(
      new MockLanguageModelV4({
        doStream: async () => ({
          stream: streamOf([
            ...textParts,
            { ...finish(unified), finishReason: { unified, raw: undefined } },
          ]),
        }),
      }),
      bill,
    )
    await readAll((await model.doStream(callOptions)).stream)
    expect(bill.complete).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        providerOutcome: "interrupted",
        finishReason: unified,
        usage: expect.objectContaining({ inputTokens: 10, outputTokens: 5 }),
      }),
    )
    expect(bill.charge).not.toHaveBeenCalled()
  })
  test("an error followed by EOF retains the provider request and model", async () => {
    const bill = billing()
    const model = wrap(
      new MockLanguageModelV4({
        doStream: async () => ({
          response: { headers: { "x-request-id": "req_12345678" } },
          stream: streamOf([
            {
              type: "response-metadata",
              id: "response1",
              modelId: "gpt-version",
            },
            { type: "error", error: new Error("broken stream") },
          ]),
        }),
      }),
      bill,
    )
    await readAll((await model.doStream(callOptions)).stream)
    expect(bill.complete).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        providerOutcome: "error",
        providerRequestId: "req_12345678",
        responseModel: "gpt-version",
      }),
    )
  })
  test("a native terminal reason from another provider cannot validate an errored stream", async () => {
    const bill = billing()
    const model = wrap(
      new MockLanguageModelV4({
        doStream: async () => ({
          stream: streamOf([
            { type: "error", error: new Error("parser") },
            {
              ...finish("stop"),
              finishReason: { unified: "stop", raw: "end_turn" },
            },
          ]),
        }),
      }),
      bill,
    )
    await readAll((await model.doStream(callOptions)).stream)
    expect(bill.complete).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        providerOutcome: "interrupted",
        verifiedBillable: false,
      }),
    )
  })
  test("a separate successful provider finish can confirm usage after an interrupted stream", async () => {
    const bill = billing()
    const model = wrap(
      new MockLanguageModelV4({
        doStream: async () => ({
          stream: streamOf([
            ...textParts,
            { type: "error", error: new Error("parser") },
            finish("stop", 100, 50),
            finish("stop", 100, 50),
          ]),
        }),
      }),
      bill,
    )
    await readAll((await model.doStream(callOptions)).stream)
    expect(bill.complete).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        providerOutcome: "interrupted",
        verifiedBillable: true,
        usage: expect.objectContaining({ inputTokens: 100, outputTokens: 50 }),
      }),
    )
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

    const error = await Promise.resolve(model.doStream(callOptions)).catch(
      (e) => e,
    )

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
