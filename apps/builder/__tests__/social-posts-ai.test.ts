// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const h = vi.hoisted(() => {
  class FakeProviderFailure extends Error {
    readonly code: string
    constructor(code: string) {
      super(code)
      this.code = code
    }
  }
  class FakeWriterError extends Error {
    readonly code: string
    constructor(code: string) {
      super(code)
      this.code = code
    }
  }
  class FakeUnavailable extends Error {}
  return {
    FakeProviderFailure,
    FakeUnavailable,
    FakeWriterError,
    assertNotBlocked: vi.fn(),
    callWriter: vi.fn(),
    generate: vi.fn(),
    pageWritingContext: vi.fn(),
    resolveConfig: vi.fn(),
    textTargetsForDestinations: vi.fn(),
    resolveModel: vi.fn(),
  }
})

vi.mock("@chatbotx.io/business", () => ({
  PostAiProviderFailure: h.FakeProviderFailure,
  resolvePostAiModel: h.resolveConfig,
  languagePromptName: (code: string) => `lang:${code}`,
  normalizeLanguageCode: (code: string) => code.toLowerCase(),
  pageWritingContextOf: h.pageWritingContext,
  socialPostAiService: {
    generate: h.generate,
    textTargetsForDestinations: h.textTargetsForDestinations,
  },
  shortestLimit: (limits: { limit: number }[]) =>
    limits.length > 0 ? Math.min(...limits.map((item) => item.limit)) : null,
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class extends Error {
    code: string
    httpStatusCode: number
    constructor(message: string, code: string, status: number) {
      super(message)
      this.code = code
      this.httpStatusCode = status
    }
  },
}))
vi.mock("@chatbotx.io/ai/post-writer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/ai/post-writer")>()),
  PostWriterProviderError: h.FakeWriterError,
  generatePostText: h.callWriter,
}))
vi.mock("@chatbotx.io/ai/post-studio", () => ({
  asProviderFailure: async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call()
    } catch (error) {
      if (error instanceof h.FakeWriterError) {
        throw new h.FakeProviderFailure(error.code)
      }
      throw error
    }
  },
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

const { generatePostText } = await import(
  "../src/features/social-posts-ai/lib/generate-post-text"
)
const { generatePostTextRequest } = await import(
  "../src/features/social-posts-ai/schema"
)

const workspace = { id: "ws-1", ownerId: "owner-1" }
const request = {
  idempotencyKey: "key-1",
  language: "VI",
  mode: "rewrite" as const,
  text: "Sale today",
}
const result = {
  limit: null,
  text: "Big sale today",
  truncated: false,
  usage: { inputChars: 10, outputChars: 14 },
}

/** Runs the callbacks the way the service does: prepare first, then produce. */
const runCallbacks = async (input: {
  prepare: () => Promise<unknown>
  produce: (prepared: unknown) => Promise<string>
}) => {
  const prepared = await input.prepare()
  await input.produce(prepared)
  return result
}

describe("generatePostText", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.assertNotBlocked.mockResolvedValue(undefined)
    h.textTargetsForDestinations.mockResolvedValue({
      limits: [],
      providers: [],
    })
    h.resolveConfig.mockResolvedValue({ model: "m", provider: "openai" })
    h.resolveModel.mockResolvedValue({ model: "m", modelId: "openai/x" })
    h.callWriter.mockResolvedValue("Big sale today")
    h.generate.mockImplementation(runCallbacks)
    h.pageWritingContext.mockResolvedValue({
      ownerInstructions: null,
      page: null,
    })
  })

  test("an edit is written in the voice of the page it goes to, with the owner's standing instructions", async () => {
    h.pageWritingContext.mockResolvedValue({
      ownerInstructions: "- Call customers 'friends'",
      page: { about: "Handmade ceramic mugs", voice: "Warm, short sentences" },
    })

    await generatePostText({
      actorId: "u1",
      request: { ...request, destinationIds: ["page-b", "page-a"] },
      workspace,
    })

    // The first of the sorted ids: the guard's request is sorted too.
    expect(h.pageWritingContext).toHaveBeenCalledWith({
      publishDestinationId: "page-a",
      workspaceId: "ws-1",
    })
    expect(h.callWriter.mock.calls[0]?.[0].request).toMatchObject({
      ownerInstructions: "- Call customers 'friends'",
      page: { about: "Handmade ceramic mugs", voice: "Warm, short sentences" },
    })
  })

  test("an edit with no destination reads no page", async () => {
    await generatePostText({ actorId: "u1", request, workspace })

    expect(h.pageWritingContext).not.toHaveBeenCalled()
    expect(h.callWriter.mock.calls[0]?.[0].request).toMatchObject({
      ownerInstructions: null,
      page: null,
    })
  })

  test("hashtags read no page: their prompt does not use it", async () => {
    await generatePostText({
      actorId: "u1",
      request: {
        idempotencyKey: "k",
        mode: "hashtags",
        text: "Sale",
        destinationIds: ["page-a"],
      },
      workspace,
    })

    expect(h.pageWritingContext).not.toHaveBeenCalled()
  })

  test("a replayed answer reads no page", async () => {
    h.generate.mockResolvedValue(result)

    await generatePostText({
      actorId: "u1",
      request: { ...request, destinationIds: ["page-a"] },
      workspace,
    })

    expect(h.pageWritingContext).not.toHaveBeenCalled()
  })

  test("is refused in a trial-expired workspace before any model work", async () => {
    h.assertNotBlocked.mockRejectedValue(
      Object.assign(new Error("expired"), { code: "workspaceBlocked" }),
    )

    await expect(
      generatePostText({ actorId: "u1", request, workspace }),
    ).rejects.toMatchObject({ code: "workspaceBlocked" })
    expect(h.generate).not.toHaveBeenCalled()
    expect(h.callWriter).not.toHaveBeenCalled()
  })

  test("answers aiNotConnected (from resolvePostAiModel) when no AI is connected, without calling the provider", async () => {
    h.resolveConfig.mockRejectedValue(
      Object.assign(new Error("none"), {
        code: "aiNotConnected",
        httpStatusCode: 409,
      }),
    )

    await expect(
      generatePostText({ actorId: "u1", request, workspace }),
    ).rejects.toMatchObject({ code: "aiNotConnected", httpStatusCode: 409 })
    expect(h.callWriter).not.toHaveBeenCalled()
  })

  test("answers aiNeedsReconfiguration when the integration is gone", async () => {
    h.resolveModel.mockRejectedValue(new h.FakeUnavailable("gone"))

    await expect(
      generatePostText({ actorId: "u1", request, workspace }),
    ).rejects.toMatchObject({ code: "aiNeedsReconfiguration" })
  })

  test("hands the service the limit, the language name and a request without the key", async () => {
    h.textTargetsForDestinations.mockResolvedValue({
      limits: [
        { limit: 500, provider: "threads" },
        { limit: 2200, provider: "instagram" },
      ],
      providers: ["threads", "instagram"],
    })

    await generatePostText({
      actorId: "u1",
      request: { ...request, destinationIds: ["2", "1", "2"] },
      workspace,
    })

    const call = h.generate.mock.calls[0]?.[0]
    expect(call.limits).toEqual([
      { limit: 500, provider: "threads" },
      { limit: 2200, provider: "instagram" },
    ])
    expect(call.idempotencyKey).toBe("key-1")
    expect(call.actorId).toBe("u1")
    expect(call.request).not.toHaveProperty("idempotencyKey")
    expect(call.request.destinationIds).toEqual(["1", "2"])
    expect(h.callWriter.mock.calls[0]?.[0].request).toMatchObject({
      languageName: "lang:vi",
      limit: 500,
      mode: "rewrite",
      text: "Sale today",
    })
  })

  test("destinations keep their limits even when the request names no network", async () => {
    h.textTargetsForDestinations.mockResolvedValue({
      limits: [{ limit: 500, provider: "threads" }],
      providers: ["threads"],
    })

    await generatePostText({
      actorId: "u1",
      request: { ...request, destinationIds: ["1"], providers: [] },
      workspace,
    })

    expect(h.callWriter.mock.calls[0]?.[0].request).toMatchObject({
      limit: 500,
    })
  })

  test("a request for named networks without destinations still keeps their text limits", async () => {
    await generatePostText({
      actorId: "u1",
      request: { ...request, providers: ["threads"] },
      workspace,
    })

    expect(h.callWriter.mock.calls[0]?.[0].request).toMatchObject({
      limit: 500,
      providerLimits: [{ limit: 500, provider: "threads" }],
    })
  })

  test("passes the seller's own request to the writer and counts it as input", async () => {
    await generatePostText({
      actorId: "u1",
      request: { ...request, instruction: "make it longer" },
      workspace,
    })

    expect(h.callWriter.mock.calls[0]?.[0].request).toMatchObject({
      instruction: "make it longer",
      mode: "rewrite",
    })
    expect(h.generate.mock.calls[0]?.[0].inputChars).toBe(
      "Sale today".length + "make it longer".length,
    )
  })

  test("a Facebook-only post is written for Facebook, though Facebook documents no text limit", async () => {
    h.textTargetsForDestinations.mockResolvedValue({
      limits: [],
      providers: ["facebook"],
    })

    await generatePostText({
      actorId: "u1",
      request: { ...request, destinationIds: ["1"] },
      workspace,
    })

    expect(h.callWriter.mock.calls[0]?.[0].request).toMatchObject({
      limit: null,
      providers: ["facebook"],
    })
  })

  test("fills the writing options from the networks and hashes the resolved values", async () => {
    h.textTargetsForDestinations.mockResolvedValue({
      limits: [
        { limit: 2200, provider: "instagram" },
        { limit: 500, provider: "threads" },
      ],
      providers: ["instagram", "threads"],
    })

    await generatePostText({
      actorId: "u1",
      request: {
        ...request,
        callToActionText: "Book now",
        destinationIds: ["1", "2"],
        perNetwork: true,
        variants: 2,
      },
      workspace,
    })

    const writer = h.callWriter.mock.calls[0]?.[0].request
    expect(writer).toMatchObject({
      callToAction: true,
      callToActionText: "Book now",
      emoji: true,
      hashtags: true,
      perNetwork: true,
      providers: ["instagram", "threads"],
      variants: 2,
    })
    expect(writer.providerLimits).toHaveLength(2)
    expect(h.generate.mock.calls[0]?.[0].request).toMatchObject({
      emoji: true,
      hashtags: true,
      providers: ["instagram", "threads"],
    })
  })

  test("explicit toggles and providers win over the defaults", async () => {
    await generatePostText({
      actorId: "u1",
      request: {
        ...request,
        emoji: false,
        hashtags: false,
        providers: ["tiktok", "tiktok"],
      },
      workspace,
    })

    expect(h.callWriter.mock.calls[0]?.[0].request).toMatchObject({
      callToAction: false,
      emoji: false,
      hashtags: false,
      providers: ["tiktok"],
      variants: 1,
    })
  })

  test("returns the service result, whose text is the first variant", async () => {
    const withVariants = {
      hashtags: [],
      limit: null,
      text: "One",
      truncated: false,
      usage: { inputChars: 1, outputChars: 6 },
      variants: [
        { limit: null, provider: null, text: "One", truncated: false },
        { limit: null, provider: null, text: "Two", truncated: false },
      ],
    }
    h.generate.mockResolvedValue(withVariants)

    const out = await generatePostText({ actorId: "u1", request, workspace })

    expect(out.text).toBe(out.variants[0]?.text)
  })

  test("maps a stored provider failure to its API error", async () => {
    h.generate.mockRejectedValue(new h.FakeProviderFailure("timeout"))

    await expect(
      generatePostText({ actorId: "u1", request, workspace }),
    ).rejects.toMatchObject({ code: "aiTimeout", httpStatusCode: 504 })

    h.generate.mockRejectedValue(new h.FakeProviderFailure("providerError"))
    await expect(
      generatePostText({ actorId: "u1", request, workspace }),
    ).rejects.toMatchObject({ code: "aiProviderError", httpStatusCode: 502 })
  })

  test("maps a rate-limited writer failure to aiRateLimited", async () => {
    h.callWriter.mockRejectedValue(new h.FakeWriterError("rateLimited"))
    h.generate.mockImplementation(runCallbacks)

    await expect(
      generatePostText({ actorId: "u1", request, workspace }),
    ).rejects.toMatchObject({ code: "aiRateLimited", httpStatusCode: 429 })
  })

  describe("model choice", () => {
    test("hands the pick to resolvePostAiModel and builds the model it returns (the choosing rules live in business)", async () => {
      h.resolveConfig.mockResolvedValue({ model: "g-1", provider: "gemini" })

      await generatePostText({
        actorId: "u1",
        request: { ...request, integrationId: "gemini", model: "g-1" },
        workspace,
      })

      expect(h.resolveConfig).toHaveBeenCalledWith({
        integrationId: "gemini",
        model: "g-1",
        workspaceId: "ws-1",
      })
      expect(h.resolveModel).toHaveBeenCalledWith({
        feature: "postWriter",
        modelConfig: { model: "g-1", provider: "gemini" },
        workspaceId: "ws-1",
      })
    })

    test("rejects an integration of another workspace as needing reconfiguration", async () => {
      h.resolveModel.mockRejectedValue(new h.FakeUnavailable("foreign"))

      await expect(
        generatePostText({
          actorId: "u1",
          request: { ...request, integrationId: "999", model: "m-1" },
          workspace,
        }),
      ).rejects.toMatchObject({ code: "aiNeedsReconfiguration" })
      expect(h.callWriter).not.toHaveBeenCalled()
    })

    test("the picked model is part of the idempotent request", async () => {
      await generatePostText({
        actorId: "u1",
        request: { ...request, integrationId: "openai", model: "a" },
        workspace,
      })

      expect(h.generate.mock.calls[0]?.[0].request).toMatchObject({
        integrationId: "openai",
        model: "a",
      })
    })
  })
})

describe("generatePostTextRequest model fields", () => {
  const parse = (extra: Record<string, unknown>) =>
    generatePostTextRequest.safeParse({
      ...request,
      language: "vi",
      ...extra,
    })

  test("accepts both fields, or neither", () => {
    expect(parse({ integrationId: "openai", model: "gpt" }).success).toBe(true)
    expect(parse({ integrationId: "42", model: "gpt" }).success).toBe(true)
    expect(parse({}).success).toBe(true)
  })

  test("rejects one field without the other", () => {
    expect(parse({ integrationId: "openai" }).success).toBe(false)
    expect(parse({ model: "gpt" }).success).toBe(false)
  })

  test("rejects an integrationId that is neither a provider nor an id", () => {
    expect(parse({ integrationId: "nope", model: "gpt" }).success).toBe(false)
  })

  test("stays a strict object", () => {
    expect(parse({ extra: 1 }).success).toBe(false)
  })
})

describe("generatePostTextRequest focus", () => {
  const opening = {
    focus: "opening",
    idempotencyKey: "k1",
    mode: "rewrite",
    text: "Old opening. The rest.",
  }
  const parse = (extra: Record<string, unknown>) =>
    generatePostTextRequest.safeParse({ ...opening, ...extra })

  test("accepts the opening focus on a rewrite", () => {
    expect(parse({}).success).toBe(true)
  })

  test.each([
    ["another mode", { mode: "shorten" }],
    ["one text per network", { perNetwork: true }],
    ["a call to action", { callToAction: true }],
    ["call to action wording", { callToActionText: "Book now" }],
  ])("rejects it with %s", (_name, extra) => {
    expect(parse(extra).success).toBe(false)
  })
})

describe("generatePostTextRequest writing options", () => {
  const parse = (extra: Record<string, unknown>) =>
    generatePostTextRequest.safeParse({ ...request, language: "vi", ...extra })

  test("accepts the new options and keeps old requests valid", () => {
    expect(parse({}).success).toBe(true)
    expect(
      parse({
        callToAction: true,
        callToActionText: "Book now",
        emoji: false,
        hashtags: true,
        perNetwork: true,
        providers: ["facebook", "threads"],
        variants: 3,
      }).success,
    ).toBe(true)
  })

  test("rejects out-of-range or unknown values", () => {
    expect(parse({ variants: 0 }).success).toBe(false)
    expect(parse({ variants: 4 }).success).toBe(false)
    expect(parse({ variants: 1.5 }).success).toBe(false)
    expect(parse({ providers: ["myspace"] }).success).toBe(false)
    expect(parse({ callToActionText: "x".repeat(81) }).success).toBe(false)
    expect(parse({ callToActionText: "  " }).success).toBe(false)
  })

  test("mode hashtags needs the text to tag", () => {
    expect(
      generatePostTextRequest.safeParse({
        idempotencyKey: "k",
        mode: "hashtags",
      }).success,
    ).toBe(false)
    expect(parse({ mode: "hashtags" }).success).toBe(true)
  })
})
