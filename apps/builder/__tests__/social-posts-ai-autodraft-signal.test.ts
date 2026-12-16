// @vitest-environment node

import { describe, expect, test, vi } from "vitest"

type Handler = (args: {
  context: Record<string, unknown>
  input: Record<string, unknown>
  signal?: AbortSignal
}) => Promise<unknown>

const h = vi.hoisted(() => {
  const handlers = new Map<string, Handler>()
  const procedure = (name: string) => {
    const chain: Record<string, unknown> = {}
    for (const method of ["route", "input", "output", "errors", "use"]) {
      chain[method] = () => chain
    }
    chain.handler = (fn: Handler) => {
      handlers.set(name, fn)
      return chain
    }
    return chain
  }
  return { autoDraftFor: vi.fn(), handlers, procedure }
})

vi.mock("@/orpc", () => ({
  authorizedAPI: {
    route: (route: { path: string }) => h.procedure(route.path),
  },
}))
vi.mock("@/middlewares/auth", () => ({
  workspaceAuthorizedMidddleware: {},
  workspacePermissionMiddleware: () => ({}),
}))
vi.mock("@/lib/orpc/orpc-error-helper", () => ({
  possibleErrorsOnChangingPlan: {},
  possibleErrorsOnCreatingDraftPost: {},
  possibleErrorsOnCreatingMedia: {},
  possibleErrorsOnFindingResource: {},
  possibleErrorsOnGeneratingPostText: {},
  possibleErrorsOnMutatingResource: {},
  possibleErrorsOnRebuildingPageProfile: {},
  possibleErrorsOnSavingOccasion: {},
  possibleErrorsOnResearch: {},
  possibleErrorsOnStudioAi: {},
  possibleErrorsOnStudioPlan: {},
  possibleErrorsOnStudioReading: {},
  possibleErrorsOnUpdatingPageProfile: {},
}))
vi.mock("@chatbotx.io/business", () => ({
  aiMediaJobService: {},
  socialPostAiStatusService: {},
  socialPostPlanService: {},
}))
vi.mock("@/features/social-posts-ai/lib/studio", () => ({
  autoDraftFor: h.autoDraftFor,
  createDraftPostFor: vi.fn(),
  draftFromIdeaFor: vi.fn(),
  reviewDraftFor: vi.fn(),
  suggestIdeasFor: vi.fn(),
  suggestOpeningsFor: vi.fn(),
  suggestTimesFor: vi.fn(),
}))
vi.mock("@/features/social-posts-ai/lib/ai-choices", () => ({}))
vi.mock("@/features/social-posts-ai/lib/generate-post-text", () => ({
  generatePostText: vi.fn(),
}))
vi.mock("@/features/social-posts-ai/lib/media-job", () => ({}))
vi.mock("@/features/social-posts-ai/lib/page-profile", () => ({}))

await import("@/features/social-posts-ai/api/private")

describe("private autoDraft", () => {
  test("hands the request's abort signal to the studio call, so Stop reaches the AI run", async () => {
    const handler = h.handlers.get(
      "/workspaces/{workspaceId}/social-posts/ai/auto-draft",
    )
    const controller = new AbortController()
    h.autoDraftFor.mockResolvedValue({})

    await handler?.({
      context: {
        user: { id: "u1" },
        workspace: { id: "ws-1", ownerId: "o1", targetCountry: null },
      },
      input: { workspaceId: "ws-1" },
      signal: controller.signal,
    })

    expect(h.autoDraftFor.mock.calls[0]?.[0].signal).toBe(controller.signal)
  })
})
