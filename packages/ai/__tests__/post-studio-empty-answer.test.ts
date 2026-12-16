import { createOpenAI } from "@ai-sdk/openai"
import { describe, expect, test } from "vitest"
import { modelFailureFacts } from "../src/core/provider-errors"
import { draftFromIdea } from "../src/server/services/post-studio/draft"
import { fitVariant } from "../src/server/services/post-studio/post"
import { PostStudioOutputError } from "../src/server/services/post-studio/shared"
import {
  generatePostText,
  PostWriterProviderError,
  type PostWriterRequest,
} from "../src/server/services/post-writer"
import { postStudioBriefs } from "./fixtures/post-studio-briefs"

const brief = postStudioBriefs[0]
if (!brief) {
  throw new Error("fixture missing")
}

const idea = {
  brief: "Giới thiệu cà phê muối",
  channelPostId: null,
  claims: [],
  id: "i1",
  needsInput: null,
  productId: null,
  source: "pageFit" as const,
  title: "Cà phê muối",
}

const writerRequest: PostWriterRequest = {
  brief: "Cà phê muối",
  callToAction: false,
  callToActionText: null,
  emoji: false,
  hashtags: false,
  languageName: null,
  limit: null,
  mode: "write",
  perNetwork: false,
  providerLimits: [],
  providers: [],
  text: null,
  tone: null,
  variants: 1,
}

const usage = {
  input_tokens: 11,
  output_tokens: 22,
  output_tokens_details: { reasoning_tokens: 7 },
  total_tokens: 33,
}
const respond = (output: unknown[], extra: Record<string, unknown> = {}) => ({
  created_at: 1,
  id: "resp_1",
  model: "gpt-5.4-mini",
  object: "response",
  output,
  status: "completed",
  usage,
  ...extra,
})
const message = (text: string) => ({
  content: [{ annotations: [], text, type: "output_text" }],
  id: "msg_1",
  role: "assistant",
  status: "completed",
  type: "message",
})
const reasoning = { id: "rs_1", summary: [], type: "reasoning" }

type Reply = () => Response
const json =
  (body: unknown, status = 200): Reply =>
  () =>
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
      status,
    })

const fakeModel = (replies: Reply[], onCall: () => void = () => undefined) => {
  let calls = 0
  const fakeFetch = (() => {
    const reply = replies[Math.min(calls, replies.length - 1)]
    calls += 1
    onCall()
    if (!reply) {
      throw new Error("no reply")
    }
    return reply()
  }) as unknown as typeof fetch
  return createOpenAI({ apiKey: "test", fetch: fakeFetch }).responses(
    "gpt-5.4-mini",
  )
}

const runDraft = async (replies: Reply[], previous?: string[]) => {
  let calls = 0
  const model = fakeModel(replies, () => {
    calls += 1
  })
  let result: Awaited<ReturnType<typeof draftFromIdea>> | undefined
  const error = await draftFromIdea({
    idea,
    model,
    previous,
    profile: brief.profile,
    providerLimits: [],
    providers: ["facebook"],
  }).then(
    (value) => {
      result = value
      return null
    },
    (caught: unknown) => caught,
  )
  return { calls, error, result }
}

describe("an empty answer from the model", () => {
  test.each([
    ["reasoning only", respond([reasoning])],
    ["no output at all", respond([])],
    ["an empty message", respond([reasoning, message("")])],
  ])("%s (finished normally) is emptyOutput, in one paid call", async (_n, body) => {
    const { calls, error } = await runDraft([json(body)])

    expect(error).toBeInstanceOf(PostStudioOutputError)
    expect(calls).toBe(1)
  })

  test("cut off by the token limit is emptyOutput in one paid call, like any empty answer", async () => {
    const cut = respond([reasoning], {
      incomplete_details: { reason: "max_output_tokens" },
      status: "incomplete",
    })

    const { calls, error } = await runDraft([json(cut)])

    expect(error).toBeInstanceOf(PostStudioOutputError)
    expect(modelFailureFacts(error)).toMatchObject({ finishReason: "length" })
    expect(calls).toBe(1)
  })

  test("a repeating first draft is kept when the retry comes back empty", async () => {
    const repeated = "Mở đầu khác. Nội dung giống hệt lần trước."
    const first = JSON.stringify({
      variants: [{ provider: "facebook", text: repeated }],
    })

    const { calls, error, result } = await runDraft(
      [json(respond([message(first)])), json(respond([reasoning]))],
      [repeated],
    )

    expect(error).toBeNull()
    expect(result?.variants[0]?.text).toBe(repeated)
    expect(calls).toBe(2)
  })

  test("the writer's empty answer carries the finish reason and usage", async () => {
    const model = fakeModel([json(respond([reasoning]))])

    const error = await generatePostText({
      model,
      request: writerRequest,
    }).then(
      () => null,
      (caught: unknown) => caught,
    )

    expect(error).toBeInstanceOf(PostStudioOutputError)
    expect(modelFailureFacts(error)).toMatchObject({
      finishReason: "stop",
      hadText: false,
      outputTokens: 22,
    })
  })

  test("a network reset is still a provider error, with no status", async () => {
    const reset: Reply = () => {
      throw new TypeError("fetch failed", { cause: new Error("ECONNRESET") })
    }

    const { calls, error } = await runDraft([reset])

    expect(error).toBeInstanceOf(PostWriterProviderError)
    expect((error as PostWriterProviderError).code).toBe("providerError")
    expect(modelFailureFacts(error).statusCode).toBeUndefined()
    expect(calls).toBe(1)
  })

  test("a 200 whose body is an error object does not crash the error checks", async () => {
    const { error } = await runDraft([
      json({ error: { code: "server_error", message: "boom" } }),
    ])

    expect(error).toBeInstanceOf(PostWriterProviderError)
    expect(error).not.toBeInstanceOf(TypeError)
  })

  test("the logged facts say why it was empty and carry no text", async () => {
    const { error } = await runDraft([json(respond([reasoning, message("")]))])

    const facts = modelFailureFacts(error)

    expect(facts).toMatchObject({
      hadText: false,
      errorChain: ["PostStudioOutputError"],
      finishReason: "stop",
      inputTokens: 11,
      modelId: "gpt-5.4-mini",
      outputTokens: 22,
      reasoningTokens: 7,
    })
    expect(JSON.stringify(facts)).not.toContain("Hello")
  })

  test("an empty fit answer is null, so the caller keeps the draft it already paid for", async () => {
    const model = fakeModel([json(respond([reasoning]))])

    const fitted = await fitVariant({
      limit: 100,
      model,
      provider: "threads",
      text: "A long draft",
    })

    expect(fitted).toBeNull()
  })

  test("text cut off by the token limit logs the finish reason", async () => {
    const cut = respond(
      [message('{"variants":[{"provider":"facebook","text":"Hel')],
      {
        incomplete_details: { reason: "max_output_tokens" },
        status: "incomplete",
      },
    )

    const { error } = await runDraft([json(cut)])

    expect(modelFailureFacts(error)).toMatchObject({ finishReason: "length" })
  })
})

describe("a draft with no network", () => {
  test("asks with a token budget instead of a zero one the SDK refuses before sending", async () => {
    let maxTokens: unknown
    const fakeFetch = ((_url: unknown, init: { body: string }) => {
      maxTokens = JSON.parse(init.body).max_output_tokens
      return json(
        respond([message('{"variants":[{"provider":null,"text":"Hello"}]}')]),
      )()
    }) as unknown as typeof fetch
    const model = createOpenAI({ apiKey: "test", fetch: fakeFetch }).responses(
      "gpt-5.4-mini",
    )

    await draftFromIdea({
      idea,
      model,
      profile: brief.profile,
      providerLimits: [],
      providers: [],
    }).catch(() => undefined)

    expect(maxTokens).toBeGreaterThan(0)
  })
})
