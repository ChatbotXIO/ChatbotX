// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

type Handler = (args: {
  context: Record<string, unknown>
  input: Record<string, unknown>
}) => Promise<unknown>

type Captured = {
  route: { method: string; path: string; description?: string }
  handler?: Handler
}

const h = vi.hoisted(() => {
  const captured: Captured[] = []
  const makeProcedure = (route: Captured["route"]) => {
    const record: Captured = { route }
    captured.push(record)
    const chain = {
      input: vi.fn(() => chain),
      output: vi.fn(() => chain),
      errors: vi.fn(() => chain),
      handler: vi.fn((fn: Handler) => {
        record.handler = fn
        return { handler: fn }
      }),
    }
    return chain
  }
  return {
    assertNotBlocked: vi.fn(),
    captured,
    createJob: vi.fn(),
    resolveDestinations: vi.fn(),
    suggestCarousel: vi.fn(),
    api: { route: vi.fn((route: Captured["route"]) => makeProcedure(route)) },
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope: () => h.api }))
vi.mock("@chatbotx.io/business", async () => ({
  PostAiProviderFailure: class extends Error {},
  callKey: (
    await vi.importActual<
      typeof import("../../../packages/business/src/social-post/hash")
    >("../../../packages/business/src/social-post/hash")
  ).callKey,
  aiMediaJobService: { create: h.createJob },
  resolveDestinations: h.resolveDestinations,
  resolvePostAiModel: vi.fn(),
  socialPostStudioService: { suggestCarousel: h.suggestCarousel },
}))
vi.mock("@chatbotx.io/ai/post-studio", () => ({
  PostStudioOutputError: class extends Error {},
  reportingPaidCalls: (model: unknown) => model,
  suggestCarousel: vi.fn(),
}))
vi.mock("@chatbotx.io/ai/translation", () => ({
  TranslationIntegrationUnavailableError: class extends Error {},
  resolveTranslationModel: vi.fn(),
}))
vi.mock("@chatbotx.io/logger", () => ({
  getChildLogger: () => ({ info: vi.fn(), warn: vi.fn() }),
  toLogSafeError: (error: unknown) => error,
}))
vi.mock("@/lib/workspace-quota", () => ({
  assertWorkspaceNotBlocked: h.assertNotBlocked,
}))
vi.mock("@/features/social-posts-ai/lib/generate-post-text", () => ({
  failureException: (code: string) => new Error(code),
  generatePostText: vi.fn(),
}))

await import("@/features/social-posts-ai/api/public")
const { createMediaRequest, suggestCarouselRequest } = await import(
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

const context = {
  apiToken: { id: "tok-1" },
  workspace: { id: "ws-1", ownerId: "owner-1", targetCountry: "VN" },
}
const slides = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    body: null,
    headline: `Slide ${index + 1}`,
  }))

beforeEach(() => {
  vi.clearAllMocks()
  h.assertNotBlocked.mockResolvedValue(undefined)
  h.resolveDestinations.mockResolvedValue(["d1"])
})

describe("suggestCarousel", () => {
  const procedure = find("POST", "/v1/posts/ai/carousel")

  test("returns the suggestion and creates no job and saves nothing", async () => {
    const suggestion = {
      kind: "sales",
      missingFacts: ["PRICE"],
      reason: "A sale",
      slides: slides(4),
    }
    h.suggestCarousel.mockResolvedValue(suggestion)

    const result = await procedure.handler({
      context,
      input: suggestCarouselRequest.parse({ text: "Salted coffee, [PRICE]" }),
    })

    expect(result).toEqual(suggestion)
    expect(h.createJob).not.toHaveBeenCalled()
    expect(h.suggestCarousel).toHaveBeenCalledWith(
      expect.objectContaining({
        photoCount: 0,
        postText: "Salted coffee, [PRICE]",
        publishDestinationId: "d1",
        workspaceId: "ws-1",
      }),
    )
  })

  test("is refused in an expired workspace before any model call", async () => {
    h.assertNotBlocked.mockRejectedValue(new Error("trialExpired"))

    await expect(
      procedure.handler({
        context,
        input: suggestCarouselRequest.parse({ text: "x" }),
      }),
    ).rejects.toThrow("trialExpired")

    expect(h.suggestCarousel).not.toHaveBeenCalled()
  })

  test("photoCount defaults to 0 and takes up to 20 photos (the most files one post takes)", () => {
    expect(suggestCarouselRequest.parse({ text: "x" }).photoCount).toBe(0)
    expect(
      suggestCarouselRequest.safeParse({ photoCount: 20, text: "x" }).success,
    ).toBe(true)
    expect(
      suggestCarouselRequest.safeParse({ photoCount: 21, text: "x" }).success,
    ).toBe(false)
    expect(
      suggestCarouselRequest.safeParse({ photoCount: -1, text: "x" }).success,
    ).toBe(false)
  })

  test("the key and the AI choice are optional, and fromPhotos is a valid kind", () => {
    expect(
      suggestCarouselRequest.safeParse({ kind: "fromPhotos", text: "x" })
        .success,
    ).toBe(true)
    expect(
      suggestCarouselRequest.safeParse({ kind: "poem", text: "x" }).success,
    ).toBe(false)
  })
})

describe("createMedia with kind carousel", () => {
  test("2 to 8 slides are accepted, with a library image or none", () => {
    expect(
      createMediaRequest.safeParse({ kind: "carousel", slides: slides(8) })
        .success,
    ).toBe(true)
    expect(
      createMediaRequest.safeParse({
        kind: "carousel",
        slides: [{ ...slides(1)[0], mediaFileId: "123" }, ...slides(1)],
      }).success,
    ).toBe(true)
  })

  test("a slide may name a public picture url instead of a library file, never both", () => {
    const ok = createMediaRequest.safeParse({
      kind: "carousel",
      slides: [
        { ...slides(1)[0], url: "https://shop.example/a.jpg" },
        ...slides(1),
      ],
    })
    const both = createMediaRequest.safeParse({
      kind: "carousel",
      slides: [
        {
          ...slides(1)[0],
          mediaFileId: "123",
          url: "https://shop.example/a.jpg",
        },
        ...slides(1),
      ],
    })

    expect(ok.success).toBe(true)
    expect(both.success).toBe(false)
  })

  test("9 slides, 1 slide, a 61-character headline or a 141-character body are refused", () => {
    const refused = (list: unknown) =>
      createMediaRequest.safeParse({ kind: "carousel", slides: list }).success
    expect(refused(slides(9))).toBe(false)
    expect(refused(slides(1))).toBe(false)
    expect(
      refused([{ body: null, headline: "x".repeat(61) }, ...slides(2)]),
    ).toBe(false)
    expect(
      refused([{ body: "x".repeat(141), headline: "A" }, ...slides(2)]),
    ).toBe(false)
  })

  test("is queued for the API credential like any other media", async () => {
    h.createJob.mockResolvedValue({ id: "job-1" })
    const procedure = find("POST", "/v1/posts/ai/media")

    await procedure.handler({
      context,
      input: createMediaRequest.parse({ kind: "carousel", slides: slides(4) }),
    })

    expect(h.createJob).toHaveBeenCalledWith(
      expect.objectContaining({
        caller: "token:tok-1",
        kind: "carousel",
        workspaceId: "ws-1",
      }),
    )
  })
})
