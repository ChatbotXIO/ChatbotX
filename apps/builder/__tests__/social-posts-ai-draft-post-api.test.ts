// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

type Handler = (args: {
  context: Record<string, unknown>
  input: Record<string, unknown>
}) => Promise<unknown>

type Captured = {
  route: { method: string; path: string; description?: string }
  errors?: Record<string, { status: number; data?: unknown }>
  handler?: Handler
}

const h = vi.hoisted(() => {
  class FakeProviderFailure extends Error {
    readonly code: string
    cause?: unknown
    constructor(code: string, cause?: unknown) {
      super(code)
      this.code = code
      this.cause = cause
    }
  }
  const captured: Captured[] = []
  const makeProcedure = (route: Captured["route"]) => {
    const record: Captured = { route }
    captured.push(record)
    const chain = {
      input: vi.fn(() => chain),
      output: vi.fn(() => chain),
      errors: vi.fn((errors: Captured["errors"]) => {
        record.errors = errors
        return chain
      }),
      handler: vi.fn((fn: Handler) => {
        record.handler = fn
        return { handler: fn }
      }),
    }
    return chain
  }
  return {
    FakeProviderFailure,
    assertNotBlocked: vi.fn(),
    captured,
    create: vi.fn(),
    resolveDestinations: vi.fn(),
    resolveModel: vi.fn(),
    resolvePostAiModel: vi.fn(),
    api: { route: vi.fn((route: Captured["route"]) => makeProcedure(route)) },
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope: () => h.api }))
vi.mock("@chatbotx.io/business", async () => ({
  PostAiProviderFailure: h.FakeProviderFailure,
  // The real key derivation: what decides whether a retry is the same call.
  callKey: (
    await vi.importActual<
      typeof import("../../../packages/business/src/social-post/hash")
    >("../../../packages/business/src/social-post/hash")
  ).callKey,
  aiMediaJobService: {},
  resolveDestinations: h.resolveDestinations,
  resolvePostAiModel: h.resolvePostAiModel,
  socialPostAiStatusService: { get: vi.fn() },
  socialPostDraftService: { create: h.create },
  socialPostStudioService: {},
}))
vi.mock("@chatbotx.io/ai/post-studio", () => ({
  PostStudioOutputError: class extends Error {},
  canResearch: () => false,
  researchTopic: vi.fn(),
  reportingPaidCalls: (model: unknown) => model,
  draftFromIdea: vi.fn(),
  fitVariant: vi.fn(),
  generatePost: vi.fn(),
  suggestIdeas: vi.fn(),
  suggestOpenings: vi.fn(),
}))
vi.mock("@chatbotx.io/ai/post-writer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/ai/post-writer")>()),
  PostWriterProviderError: class extends Error {},
}))
vi.mock("@chatbotx.io/ai/translation", () => ({
  TranslationIntegrationUnavailableError: class extends Error {},
  resolveTranslationModel: h.resolveModel,
}))
vi.mock("@chatbotx.io/logger", () => ({
  getChildLogger: () => ({ info: vi.fn(), warn: vi.fn() }),
  toLogSafeError: (error: unknown) => error,
}))
vi.mock("@/lib/workspace-quota", () => ({
  assertWorkspaceNotBlocked: h.assertNotBlocked,
}))
vi.mock("@/features/social-posts-ai/lib/generate-post-text", () => ({
  generatePostText: vi.fn(),
  failureException: (code: string) =>
    Object.assign(new Error(code), { failure: code }),
}))

await import("@/features/social-posts-ai/api/public")
const { createDraftPostRequest, suggestOpeningsRequest } = await import(
  "@/features/social-posts-ai/schema"
)

const procedure = (() => {
  const found = h.captured.find(
    (p) =>
      p.route.method === "POST" && p.route.path === "/v1/posts/ai/draft-post",
  )
  if (!found?.handler) {
    throw new Error("createDraftPost is not registered")
  }
  return { ...found, handler: found.handler }
})()

const workspace = { id: "ws-1", ownerId: "owner-1", targetCountry: "VN" }
const call = (input: Record<string, unknown>, tokenId = "tok-1") =>
  procedure.handler({
    context: { apiToken: { id: tokenId }, workspace },
    input: createDraftPostRequest.parse(input),
  })
const lastArgs = () => h.create.mock.calls.at(-1)?.[0]

beforeEach(() => {
  vi.clearAllMocks()
  h.assertNotBlocked.mockResolvedValue(undefined)
  h.resolveDestinations.mockResolvedValue(["d1", "d2"])
  h.resolvePostAiModel.mockResolvedValue({ model: "m", provider: "openai" })
  h.resolveModel.mockResolvedValue({ model: "language-model" })
  h.create.mockResolvedValue({ socialPostId: "p1" })
})

describe("createDraftPost", () => {
  test("needs nothing: no prompt, no destinations, no key, no AI choice", async () => {
    await call({})

    // The service resolves them, after the caller's own key is looked up.
    expect(h.resolveDestinations).not.toHaveBeenCalled()
    expect(lastArgs()).toMatchObject({
      author: { createdById: null, createdVia: "api" },
      caller: "token:tok-1",
      destinations: undefined,
      media: "product",
      prompt: null,
      workspaceId: "ws-1",
    })
  })

  test("passes the sentence, the destinations and the time as they were sent", async () => {
    await call({
      destinations: ["instagram"],
      media: "none",
      prompt: "giới thiệu cà phê muối",
      when: "2026-12-06T19:00:00+07:00",
    })

    expect(lastArgs()).toMatchObject({
      destinations: ["instagram"],
      media: "none",
      prompt: "giới thiệu cà phê muối",
      when: "2026-12-06T19:00:00+07:00",
    })
  })

  test("an identical call is the same call; another sentence, another token or other destinations are not", async () => {
    await call({ prompt: "a" })
    const first = lastArgs().run
    await call({ prompt: "a" })
    const same = lastArgs().run
    await call({ prompt: "b" })
    const otherPrompt = lastArgs().run
    await call({ prompt: "a" }, "tok-2")
    const otherToken = lastArgs().run
    await call({ destinations: ["d9"], prompt: "a" })
    const otherDestinations = lastArgs().run

    expect(same.idempotencyKey).toBe(first.idempotencyKey)
    for (const other of [otherPrompt, otherToken, otherDestinations]) {
      expect(other.idempotencyKey).not.toBe(first.idempotencyKey)
    }
  })

  test("a sent key names the call", async () => {
    await call({ idempotencyKey: "k1", prompt: "a" })
    const first = lastArgs().run
    await call({ idempotencyKey: "k1", prompt: "b" })

    expect(lastArgs().run.idempotencyKey).toBe(first.idempotencyKey)
  })

  test("only a key the caller sent makes the draft idempotent in the database", async () => {
    await call({ prompt: "a" })
    expect(lastArgs().callerSentKey).toBe(false)

    await call({ idempotencyKey: "k9", prompt: "a" })
    expect(lastArgs().callerSentKey).toBe(true)
  })

  test("one call at a time per credential", async () => {
    await call({}, "tok-7")

    expect(lastArgs().run.actorId).toBe("tok-7")
  })

  test("the AI is chosen by the server when none is sent, and the choice is part of the call", async () => {
    await call({})
    await lastArgs().run.prepare({ paid: () => undefined })

    expect(h.resolvePostAiModel).toHaveBeenCalledWith({
      integrationId: undefined,
      model: undefined,
      workspaceId: "ws-1",
    })

    await call({ integrationId: "claude", model: "sonnet" })
    expect(lastArgs().run.choice).toEqual({
      integrationId: "claude",
      model: "sonnet",
    })
  })

  test("which AI was used is told to the caller (the ops carry it)", async () => {
    await call({})

    expect(
      (await lastArgs().run.prepare({ paid: () => undefined })).used,
    ).toEqual({
      model: "m",
      provider: "openai",
    })
  })

  test("no AI connected: the model is not built, aiNotConnected reaches the caller", async () => {
    const notConnected = Object.assign(new Error("none"), {
      code: "aiNotConnected",
    })
    h.resolvePostAiModel.mockRejectedValue(notConnected)
    await call({})

    await expect(
      lastArgs().run.prepare({ paid: () => undefined }),
    ).rejects.toBe(notConnected)
    expect(procedure.errors?.aiNotConnected).toMatchObject({
      status: 409,
      data: expect.anything(),
    })
  })

  test("declares the destination choices the caller can pick from", () => {
    expect(procedure.errors).toMatchObject({
      destinationAmbiguous: { status: 422, data: expect.anything() },
      destinationUnmatched: { status: 422, data: expect.anything() },
      aiRequestInProgress: expect.anything(),
      aiKeyReused: expect.anything(),
    })
  })

  test("an expired workspace is refused before the destinations are looked up", async () => {
    h.assertNotBlocked.mockRejectedValue(new Error("402"))

    await expect(call({})).rejects.toThrow("402")
    expect(h.resolveDestinations).not.toHaveBeenCalled()
    expect(h.create).not.toHaveBeenCalled()
  })

  test("the guard's provider failure becomes the API error", async () => {
    h.create.mockRejectedValue(new h.FakeProviderFailure("timeout"))

    await expect(call({})).rejects.toMatchObject({ failure: "timeout" })
  })

  test("an opening needs a sentence, and reaches the service with it", async () => {
    expect(
      createDraftPostRequest.safeParse({ opening: "Mặn mà?" }).success,
    ).toBe(false)

    await call({ opening: "Mặn mà?", prompt: "cà phê muối" })

    expect(lastArgs()).toMatchObject({
      opening: "Mặn mà?",
      prompt: "cà phê muối",
    })
  })

  test("a format needs a sentence; threadPieces needs a thread, 2 to 10", async () => {
    const ok = (input: Record<string, unknown>) =>
      createDraftPostRequest.safeParse(input).success
    expect(ok({ format: "long" })).toBe(false)
    expect(ok({ format: "long", prompt: "x", threadPieces: 3 })).toBe(false)
    expect(ok({ format: "thread", prompt: "x", threadPieces: 11 })).toBe(false)
    expect(ok({ format: "thread", prompt: "x", threadPieces: 1 })).toBe(false)

    await call({ format: "thread", prompt: "x", threadPieces: 4 })

    expect(lastArgs()).toMatchObject({ format: "thread", threadPieces: 4 })
  })

  test("research needs a sentence; sourceIds need a researchId", async () => {
    const id = "6f1c1f9e-6f0a-4c35-9b8e-2a4e3b8f0a11"
    const ok = (input: Record<string, unknown>) =>
      createDraftPostRequest.safeParse(input).success
    expect(ok({ researchId: id })).toBe(false)
    expect(ok({ prompt: "x", sourceIds: ["s1"] })).toBe(false)
    expect(ok({ prompt: "x", researchId: "not-a-uuid" })).toBe(false)

    await call({ prompt: "x", researchId: id, sourceIds: ["s1"] })

    expect(lastArgs()).toMatchObject({
      research: { researchId: id, sourceIds: ["s1"] },
    })
  })

  test("openings take an idea or a sentence, exactly one", () => {
    const idea = {
      brief: "",
      channelPostId: null,
      claims: [],
      id: "1",
      needsInput: null,
      productId: null,
      source: "pageFit",
      title: "Coffee",
    }
    expect(suggestOpeningsRequest.safeParse({ prompt: "cà phê" }).success).toBe(
      true,
    )
    expect(suggestOpeningsRequest.safeParse({ idea }).success).toBe(true)
    expect(suggestOpeningsRequest.safeParse({}).success).toBe(false)
    expect(
      suggestOpeningsRequest.safeParse({ idea, prompt: "cà phê" }).success,
    ).toBe(false)
  })

  test("half an AI choice, an unknown field or an empty sentence is refused", () => {
    expect(
      createDraftPostRequest.safeParse({ integrationId: "openai" }).success,
    ).toBe(false)
    expect(createDraftPostRequest.safeParse({ nope: 1 }).success).toBe(false)
    expect(createDraftPostRequest.safeParse({ prompt: "  " }).success).toBe(
      false,
    )
  })

  test("the description tells an agent it never schedules or publishes", () => {
    expect(procedure.route.description).toContain(
      "Never schedules or publishes",
    )
    expect(procedure.route.description).toContain("`missing`")
  })
})
