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
  return {
    FakeProviderFailure,
    assertNotBlocked: vi.fn(),
    create: vi.fn(),
    getItem: vi.fn(),
    replaceItem: vi.fn(),
    resolveDestinations: vi.fn(),
  }
})

vi.mock("@chatbotx.io/business", async () => ({
  PostAiProviderFailure: h.FakeProviderFailure,
  // The real key derivation: what the tests below assert is its outcome.
  callKey: (await import("../../../packages/business/src/social-post/hash"))
    .callKey,
  resolveDestinations: h.resolveDestinations,
  resolvePostAiModel: vi.fn(),
  socialPostDraftService: {},
  socialPostPlanService: {
    create: h.create,
    getItem: h.getItem,
    replaceItem: h.replaceItem,
  },
  socialPostStudioService: {},
}))
vi.mock("@chatbotx.io/business/post-ai-model-choice", () => ({
  isAiIntegrationId: () => true,
}))
vi.mock("@chatbotx.io/ai", () => ({ modelFailureFacts: () => ({}) }))
vi.mock("@chatbotx.io/ai/post-studio", () => ({
  PostStudioOutputError: class extends Error {},
  draftFromIdea: vi.fn(),
  fitVariant: vi.fn(),
  generatePost: vi.fn(),
  reportingPaidCalls: vi.fn(),
  suggestCarousel: vi.fn(),
  suggestIdeas: vi.fn(),
  suggestOpenings: vi.fn(),
  suggestPlan: vi.fn(),
  writeStoryboard: vi.fn(),
}))
vi.mock("@chatbotx.io/ai/post-writer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/ai/post-writer")>()),
  PostWriterProviderError: class extends Error {},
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

const { createPlanFor, replacePlanItemFor } = await import(
  "../src/features/social-posts-ai/lib/plan"
)
const { createPlanRequest, planItemIdFields, replacePlanItemRequest } =
  await import("../src/features/social-posts-ai/schema")

const ctx = {
  actorId: "u1",
  caller: "user:u1",
  workspace: {
    id: "ws-1",
    ownerId: "owner-1",
    targetCountry: "VN",
    timezone: "UTC",
  },
}
const plan = { id: "plan-1", items: [] }

beforeEach(() => {
  vi.clearAllMocks()
  h.assertNotBlocked.mockResolvedValue(undefined)
  h.resolveDestinations.mockResolvedValue(["d-1", "d-2"])
})

describe("the plan requests", () => {
  test("days default to 30 and posts per week to 3, and nothing is required", () => {
    expect(createPlanRequest.parse({})).toMatchObject({
      days: 30,
      postsPerWeek: 3,
    })
  })

  test.each([
    [{ days: 14 }],
    [{ days: 30, postsPerWeek: 8 }],
    [{ postsPerWeek: 0 }],
    [{ unknown: true }],
  ])("%j is refused", (input) => {
    expect(createPlanRequest.safeParse(input).success).toBe(false)
  })

  test("an AI integration is sent together with its model or not at all", () => {
    expect(
      createPlanRequest.safeParse({ integrationId: "openai" }).success,
    ).toBe(false)
    expect(
      replacePlanItemRequest.safeParse({
        id: "1",
        itemId: "2",
        integrationId: "openai",
      }).success,
    ).toBe(false)
  })

  test("a line is named by plan and line id", () => {
    expect(planItemIdFields.safeParse({ id: "1" }).success).toBe(false)
    expect(planItemIdFields.safeParse({ id: "1", itemId: "2" }).success).toBe(
      true,
    )
  })

  test("plan and line ids are bigint ids: anything else is a 400, never a database error", () => {
    expect(planItemIdFields.safeParse({ id: "p", itemId: "2" }).success).toBe(
      false,
    )
    expect(planItemIdFields.safeParse({ id: "1", itemId: "i" }).success).toBe(
      false,
    )
    expect(
      planItemIdFields.safeParse({ id: "1", itemId: "1".repeat(19) }).success,
    ).toBe(false)
  })
})

describe("createPlanFor", () => {
  const request = createPlanRequest.parse({})

  test("is refused in a trial-expired workspace before the plan service runs", async () => {
    h.assertNotBlocked.mockRejectedValue(
      Object.assign(new Error("expired"), { code: "workspaceBlocked" }),
    )

    await expect(
      createPlanFor({ ...ctx, createdBy: "u1" }, request),
    ).rejects.toMatchObject({ code: "workspaceBlocked" })
    expect(h.create).not.toHaveBeenCalled()
  })

  test("resolves the destinations itself and hands them, the creator and the cadence to the service", async () => {
    h.create.mockResolvedValue({ plan })

    const result = await createPlanFor({ ...ctx, createdBy: "u1" }, request)

    expect(h.resolveDestinations).toHaveBeenCalledWith({
      destinations: undefined,
      workspaceId: "ws-1",
    })
    expect(h.create).toHaveBeenCalledWith(
      expect.objectContaining({
        country: "VN",
        createdBy: "u1",
        days: 30,
        destinationIds: ["d-1", "d-2"],
        postsPerWeek: 3,
        workspaceId: "ws-1",
      }),
    )
    expect(result).toEqual({ needsBusinessDescription: false, plan })
  })

  test("a page with nothing to build from answers needsBusinessDescription and no plan", async () => {
    h.create.mockResolvedValue({ needsBusinessDescription: true })

    expect(await createPlanFor({ ...ctx, createdBy: null }, request)).toEqual({
      needsBusinessDescription: true,
      plan: null,
    })
  })

  test("a destination of another workspace stays a 404", async () => {
    h.resolveDestinations.mockRejectedValue(
      Object.assign(new Error("Destination not found"), {
        httpStatusCode: 404,
      }),
    )

    await expect(
      createPlanFor(
        { ...ctx, createdBy: "u1" },
        createPlanRequest.parse({ destinations: ["999"] }),
      ),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
    expect(h.create).not.toHaveBeenCalled()
  })

  const keyOf = async (request: Parameters<typeof createPlanFor>[1]) => {
    h.create.mockClear()
    h.create.mockResolvedValue({ plan })
    await createPlanFor({ ...ctx, createdBy: "u1" }, request)
    return h.create.mock.calls[0][0].run.idempotencyKey as string
  }

  test("the same request is the same call, the caller's key or another request makes another", async () => {
    const same = await keyOf(request)

    expect(await keyOf(request)).toBe(same)
    expect(await keyOf(createPlanRequest.parse({ days: 7 }))).not.toBe(same)
    expect(
      await keyOf(createPlanRequest.parse({ idempotencyKey: "mine" })),
    ).not.toBe(same)
  })

  test("a provider failure becomes the API's own error", async () => {
    h.create.mockRejectedValue(new h.FakeProviderFailure("aiProviderError"))

    await expect(
      createPlanFor({ ...ctx, createdBy: "u1" }, request),
    ).rejects.toMatchObject({ code: "aiProviderError" })
  })
})

describe("replacePlanItemFor", () => {
  const item = (ideaId: string) => ({ id: "21", idea: { id: ideaId } })
  const replaceKey = async (
    ideaId: string,
    extra: Record<string, unknown> = {},
  ) => {
    h.getItem.mockResolvedValue(item(ideaId))
    h.replaceItem.mockClear()
    h.replaceItem.mockResolvedValue({ id: "21" })
    await replacePlanItemFor(
      ctx,
      replacePlanItemRequest.parse({ id: "11", itemId: "21", ...extra }),
    )
    return h.replaceItem.mock.calls[0][0].run.idempotencyKey as string
  }

  test("is a paid call: refused when the workspace is blocked, else the service replaces the line", async () => {
    h.getItem.mockResolvedValue(item("a"))
    h.replaceItem.mockResolvedValue({ id: "21" })
    const request = replacePlanItemRequest.parse({ id: "11", itemId: "21" })

    await replacePlanItemFor(ctx, request)

    expect(h.replaceItem).toHaveBeenCalledWith(
      expect.objectContaining({
        country: "VN",
        itemId: "21",
        planId: "11",
        workspaceId: "ws-1",
      }),
    )
    h.assertNotBlocked.mockRejectedValue(
      Object.assign(new Error("expired"), { code: "workspaceBlocked" }),
    )
    h.replaceItem.mockClear()
    await expect(replacePlanItemFor(ctx, request)).rejects.toMatchObject({
      code: "workspaceBlocked",
    })
    expect(h.replaceItem).not.toHaveBeenCalled()
  })

  test("a second replace of the same line is a new call, because the line holds another idea now", async () => {
    const first = await replaceKey("idea-1")

    expect(await replaceKey("idea-2")).not.toBe(first)
  })

  test("a retry with the line in the same state is the same call", async () => {
    const first = await replaceKey("idea-1")

    expect(await replaceKey("idea-1")).toBe(first)
  })

  test("the caller's own key stays the same across line states, so a lost response can be retried", async () => {
    const first = await replaceKey("idea-1", { idempotencyKey: "mine" })

    expect(await replaceKey("idea-2", { idempotencyKey: "mine" })).toBe(first)
  })

  test("a line that is not this workspace's is 404 before any model call", async () => {
    h.getItem.mockRejectedValue(
      Object.assign(new Error("Plan item not found"), { httpStatusCode: 404 }),
    )

    await expect(
      replacePlanItemFor(
        ctx,
        replacePlanItemRequest.parse({ id: "11", itemId: "22" }),
      ),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
    expect(h.replaceItem).not.toHaveBeenCalled()
  })
})
