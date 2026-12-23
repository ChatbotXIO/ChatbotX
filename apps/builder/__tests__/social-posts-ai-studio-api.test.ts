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
  class FakeUnavailable extends Error {}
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
    FakeUnavailable,
    assertNotBlocked: vi.fn(),
    captured,
    draftFromIdea: vi.fn(),
    reviewDraft: vi.fn(),
    resolveDestinations: vi.fn(),
    reportingPaidCalls: vi.fn((model: unknown, _paid?: unknown) => model),
    resolveModel: vi.fn(),
    resolvePostAiModel: vi.fn(),
    suggestIdeasAi: vi.fn(),
    suggestIdeasService: vi.fn(),
    suggestTimes: vi.fn(),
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
  socialPostStudioService: {
    autoDraft: vi.fn(),
    draftFromIdea: h.draftFromIdea,
    reviewDraft: h.reviewDraft,
    suggestIdeas: h.suggestIdeasService,
    suggestOpenings: vi.fn(),
    suggestTimes: h.suggestTimes,
  },
}))
// The mapping of a model failure to the guard's shape (`asProviderFailure`)
// is the real one; only the model calls are faked.
vi.mock("@chatbotx.io/ai/post-studio", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/ai/post-studio")>()),
  reportingPaidCalls: h.reportingPaidCalls,
  draftFromIdea: h.draftFromIdea,
  suggestIdeas: h.suggestIdeasAi,
  suggestOpenings: vi.fn(),
}))
vi.mock("@chatbotx.io/ai/translation", () => ({
  TranslationIntegrationUnavailableError: h.FakeUnavailable,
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
const { PostStudioOutputError } = await import("@chatbotx.io/ai/post-studio")
const { PostWriterProviderError } = await import("@chatbotx.io/ai/post-writer")
const { suggestIdeasRequest, suggestTimesFields } = await import(
  "@/features/social-posts-ai/schema"
)

const find = (method: string, path: string) => {
  const found = h.captured.find(
    (p) => p.route.method === method && p.route.path === path,
  )
  if (!found?.handler) {
    throw new Error(`No procedure registered for ${method} ${path}`)
  }
  return { ...found, handler: found.handler }
}

const workspace = {
  id: "ws-1",
  ownerId: "owner-1",
  targetCountry: "VN",
  timezone: "Asia/Ho_Chi_Minh",
}
const contextOf = (tokenId: string) => ({
  apiToken: { id: tokenId },
  workspace,
})
const ideasProcedure = find("POST", "/v1/posts/ai/ideas")
const idea = {
  brief: "Salted coffee",
  channelPostId: null,
  claims: [],
  id: "i1",
  needsInput: null,
  productId: null,
  source: "pageFit",
  title: "Salted coffee",
}

type Run = {
  actorId: string
  idempotencyKey: string
  prepare: (context: { paid: () => void }) => Promise<{
    suggestIdeas: (input: Record<string, unknown>) => Promise<unknown>
  }>
}
const lastRun = (): Run => h.suggestIdeasService.mock.calls.at(-1)?.[0].run

const callIdeas = async (input: Record<string, unknown>, tokenId = "tok-1") => {
  await ideasProcedure.handler({
    context: contextOf(tokenId),
    input: suggestIdeasRequest.parse(input),
  })
  return lastRun()
}

beforeEach(() => {
  vi.clearAllMocks()
  h.assertNotBlocked.mockResolvedValue(undefined)
  h.resolveDestinations.mockResolvedValue(["d1", "d2"])
  h.resolvePostAiModel.mockResolvedValue({ model: "m", provider: "openai" })
  h.resolveModel.mockResolvedValue({ model: "language-model" })
  h.suggestIdeasService.mockResolvedValue({ ideas: [idea] })
})

describe("the replay key of an AI studio call", () => {
  test("with no idempotencyKey, an identical call is the same call", async () => {
    const first = await callIdeas({ from: { text: "salted coffee" } })
    const second = await callIdeas({ from: { text: "salted coffee" } })

    expect(first.idempotencyKey).toBe(second.idempotencyKey)
  })

  test("a different request, another token or another AI choice is another call", async () => {
    const base = await callIdeas({ from: { text: "salted coffee" } })

    for (const other of [
      await callIdeas({ from: { text: "iced tea" } }),
      await callIdeas({ from: { text: "salted coffee" } }, "tok-2"),
      await callIdeas({
        from: { text: "salted coffee" },
        integrationId: "openai",
        model: "gpt",
      }),
    ]) {
      expect(other.idempotencyKey).not.toBe(base.idempotencyKey)
    }
  })

  test("a call that is the same but for what the server filled in is another call", async () => {
    const before = await callIdeas({})
    h.resolveDestinations.mockResolvedValue(["d9"])
    const after = await callIdeas({})

    expect(after.idempotencyKey).not.toBe(before.idempotencyKey)
  })

  test("a sent key names the call; another token with the same key does not share it", async () => {
    const first = await callIdeas({ idempotencyKey: "k1", from: { text: "a" } })
    const retry = await callIdeas({ idempotencyKey: "k1", from: { text: "b" } })
    const other = await callIdeas(
      { idempotencyKey: "k1", from: { text: "a" } },
      "tok-2",
    )

    expect(retry.idempotencyKey).toBe(first.idempotencyKey)
    expect(other.idempotencyKey).not.toBe(first.idempotencyKey)
  })

  test("one call at a time per credential, not for every API caller", async () => {
    expect((await callIdeas({}, "tok-7")).actorId).toBe("tok-7")
  })
})

describe("choosing the AI", () => {
  test("with nothing sent, the server chooses: no 409 aiModelNotChosen", async () => {
    const run = await callIdeas({})
    await run.prepare({ paid: () => undefined })

    expect(h.resolvePostAiModel).toHaveBeenCalledWith({
      integrationId: undefined,
      model: undefined,
      workspaceId: "ws-1",
    })
    expect(ideasProcedure.errors).not.toHaveProperty("aiModelNotChosen")
  })

  test("a choice that was sent reaches the resolver", async () => {
    const run = await callIdeas({ integrationId: "claude", model: "sonnet" })
    await run.prepare({ paid: () => undefined })

    expect(h.resolvePostAiModel).toHaveBeenCalledWith({
      integrationId: "claude",
      model: "sonnet",
      workspaceId: "ws-1",
    })
  })

  test("no AI connected answers aiNotConnected, which the route declares with a fix", async () => {
    const notConnected = Object.assign(new Error("none"), {
      code: "aiNotConnected",
    })
    h.resolvePostAiModel.mockRejectedValue(notConnected)
    const run = await callIdeas({})

    await expect(run.prepare({ paid: () => undefined })).rejects.toBe(
      notConnected,
    )
    expect(ideasProcedure.errors?.aiNotConnected).toMatchObject({
      status: 409,
      data: expect.anything(),
    })
  })

  test("an integration that cannot be used is aiNeedsReconfiguration", async () => {
    h.resolveModel.mockRejectedValue(new h.FakeUnavailable("nope"))
    const run = await callIdeas({})

    await expect(run.prepare({ paid: () => undefined })).rejects.toMatchObject({
      failure: "integrationUnavailable",
    })
  })

  test("half a choice is refused", () => {
    expect(
      suggestIdeasRequest.safeParse({ integrationId: "openai" }).success,
    ).toBe(false)
    expect(suggestIdeasRequest.safeParse({ model: "gpt" }).success).toBe(false)
  })
})

describe("model failures", () => {
  const ops = async () =>
    (await (await callIdeas({})).prepare({ paid: () => undefined }))
      .suggestIdeas

  test("an answer the model could not shape is remembered as emptyOutput", async () => {
    h.suggestIdeasAi.mockRejectedValue(new PostStudioOutputError("3 ideas"))

    await expect((await ops())({})).rejects.toMatchObject({
      code: "emptyOutput",
    })
  })

  test("the model is bound so every provider call it makes tells the guard it was paid", async () => {
    const paid = vi.fn()

    await (await callIdeas({})).prepare({ paid })

    expect(h.reportingPaidCalls).toHaveBeenCalledTimes(1)
    expect(h.reportingPaidCalls.mock.calls[0]?.[1]).toBe(paid)
  })

  test("a provider failure keeps its code", async () => {
    h.suggestIdeasAi.mockRejectedValue(
      new PostWriterProviderError("rateLimited", undefined),
    )

    await expect((await ops())({})).rejects.toMatchObject({
      code: "rateLimited",
    })
  })

  test("the guard's provider failure becomes the API error", async () => {
    h.suggestIdeasService.mockRejectedValue(
      new h.FakeProviderFailure("timeout"),
    )

    await expect(callIdeas({})).rejects.toMatchObject({ failure: "timeout" })
  })
})

describe("expired workspace", () => {
  test("the paid calls are refused before anything is looked up or paid", async () => {
    h.assertNotBlocked.mockRejectedValue(new Error("402"))

    await expect(callIdeas({})).rejects.toThrow("402")
    expect(h.suggestIdeasService).not.toHaveBeenCalled()
    expect(h.resolveDestinations).not.toHaveBeenCalled()
  })

  test("times and review cost nothing, so they are not refused", async () => {
    h.assertNotBlocked.mockRejectedValue(new Error("402"))
    h.suggestTimes.mockResolvedValue({ suggestions: [] })
    h.reviewDraft.mockResolvedValue({ issues: [] })

    await expect(
      find("GET", "/v1/posts/ai/time-suggestions").handler({
        context: contextOf("tok-1"),
        input: suggestTimesFields.parse({}),
      }),
    ).resolves.toEqual({ suggestions: [] })
    await expect(
      find("POST", "/v1/posts/ai/review").handler({
        context: contextOf("tok-1"),
        input: { media: [], targets: [], text: "Sale" },
      }),
    ).resolves.toEqual({ issues: [] })
    expect(h.assertNotBlocked).not.toHaveBeenCalled()
  })
})

describe("destinations and results", () => {
  test("a destination of another workspace stops the call with its 404", async () => {
    const notFound = Object.assign(new Error("Destination not found"), {
      code: "notFound",
    })
    h.resolveDestinations.mockRejectedValue(notFound)

    await expect(callIdeas({ destination: "999" })).rejects.toBe(notFound)
    expect(h.resolveDestinations).toHaveBeenCalledWith({
      destinations: ["999"],
      workspaceId: "ws-1",
    })
    expect(h.suggestIdeasService).not.toHaveBeenCalled()
  })

  test("a page with nothing to build from answers needsBusinessDescription and no ideas", async () => {
    h.suggestIdeasService.mockResolvedValue({ needsBusinessDescription: true })

    await expect(
      ideasProcedure.handler({
        context: contextOf("tok-1"),
        input: suggestIdeasRequest.parse({}),
      }),
    ).resolves.toEqual({ ideas: [], needsBusinessDescription: true })
  })

  test("the workspace's country and time zone reach the occasions", async () => {
    await ideasProcedure.handler({
      context: contextOf("tok-1"),
      input: suggestIdeasRequest.parse({}),
    })

    expect(h.suggestIdeasService).toHaveBeenCalledWith(
      expect.objectContaining({
        country: "VN",
        timezone: "Asia/Ho_Chi_Minh",
      }),
    )
  })

  test("the ideas come back with needsBusinessDescription false", async () => {
    await expect(
      ideasProcedure.handler({
        context: contextOf("tok-1"),
        input: suggestIdeasRequest.parse({}),
      }),
    ).resolves.toEqual({ ideas: [idea], needsBusinessDescription: false })
  })

  test("the draft takes several destinations and reads the profile of the first", async () => {
    h.draftFromIdea.mockResolvedValue({ missingFacts: [], variants: [] })
    h.resolveDestinations.mockResolvedValue(["d2", "d1"])
    h.draftFromIdea.mockClear()
    const draft = find("POST", "/v1/posts/ai/draft")
    const { draftFromIdeaRequest } = await import(
      "@/features/social-posts-ai/schema"
    )

    await draft.handler({
      context: contextOf("tok-1"),
      input: draftFromIdeaRequest.parse({
        destinations: ["instagram"],
        idea,
        opening: "Cold and creamy.",
      }),
    })

    expect(h.resolveDestinations).toHaveBeenCalledWith({
      destinations: ["instagram"],
      workspaceId: "ws-1",
    })
    expect(h.draftFromIdea).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationIds: ["d2", "d1"],
        publishDestinationId: "d2",
      }),
    )
  })
  test("the draft passes the length the seller chose, and refuses a thread", async () => {
    h.draftFromIdea.mockResolvedValue({ missingFacts: [], variants: [] })
    h.resolveDestinations.mockResolvedValue(["d1"])
    h.draftFromIdea.mockClear()
    const draft = find("POST", "/v1/posts/ai/draft")
    const { draftFromIdeaRequest } = await import(
      "@/features/social-posts-ai/schema"
    )

    await draft.handler({
      context: contextOf("tok-1"),
      input: draftFromIdeaRequest.parse({ format: "long", idea }),
    })

    expect(h.draftFromIdea).toHaveBeenCalledWith(
      expect.objectContaining({ format: "long" }),
    )
    expect(
      draftFromIdeaRequest.safeParse({ format: "thread", idea }).success,
    ).toBe(false)
  })
})

describe("the routes", () => {
  test("the paid ones are POST and say so in their description for agents", () => {
    for (const path of [
      "/v1/posts/ai/ideas",
      "/v1/posts/ai/openings",
      "/v1/posts/ai/draft",
      "/v1/posts/ai/auto-draft",
    ]) {
      const { route } = find("POST", path)
      expect(route.description).toContain("Example:")
      expect(route.description).toContain("403 `trialExpired`")
    }
  })
})
