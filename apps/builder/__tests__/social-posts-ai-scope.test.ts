// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  findWorkspaceByTokenHash,
  isWorkspaceScheduledForDeletion,
  getAccessState,
  isAtLimit,
  assertApiNotRateLimited,
} = vi.hoisted(() => ({
  findWorkspaceByTokenHash: vi.fn(),
  isWorkspaceScheduledForDeletion: vi.fn().mockReturnValue(false),
  getAccessState: vi.fn().mockResolvedValue({ blocked: false }),
  isAtLimit: vi.fn().mockResolvedValue(false),
  assertApiNotRateLimited: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@chatbotx.io/business", () => ({
  isBillingEnabled: async () => true,
  workspaceApiTokenService: { findWorkspaceByTokenHash },
  isWorkspaceScheduledForDeletion,
  userQuotaService: { getAccessState },
  quotaEnforcementService: { isAtLimit },
  PostAiProviderFailure: class extends Error {},
  aiMediaJobService: {},
  callKey: vi.fn(),
  resolveDestinations: vi.fn(),
  resolvePostAiModel: vi.fn(),
  socialPostStudioService: {},
}))
vi.mock("@chatbotx.io/ai/translation", () => ({
  TranslationIntegrationUnavailableError: class extends Error {},
  resolveTranslationModel: vi.fn(),
}))
vi.mock("@/features/social-posts-ai/lib/generate-post-text", () => ({
  failureException: vi.fn(),
  generatePostText: vi.fn(),
}))
vi.mock("@/lib/workspace-quota", () => ({ assertWorkspaceNotBlocked: vi.fn() }))

vi.mock("@chatbotx.io/redis", () => ({
  withCache: vi.fn((_key: string, loader: () => unknown) => loader()),
  invalidateCacheByTags: vi.fn(),
  bloomFilter: {},
}))
vi.mock("@/lib/log", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))
vi.mock("@/lib/rate-limit/api-rate-limit", () => ({ assertApiNotRateLimited }))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "203.0.113.9",
}))
vi.mock("@/env", () => ({ isCloud: () => true }))
// `authorizedAPI` pulls in the full better-auth stack: irrelevant here.
vi.mock("@/middlewares/auth", () => ({ authMiddleware: vi.fn() }))

const { call } = await import("@orpc/server")
const { socialPostsAiPublicRouter } = await import(
  "../src/features/social-posts-ai/api/public"
)

const idea = {
  brief: "b",
  channelPostId: null,
  claims: [],
  id: "i1",
  needsInput: null,
  productId: null,
  source: "pageFit",
  title: "t",
}

const STUDIO_ROUTES: [keyof typeof socialPostsAiPublicRouter, object][] = [
  ["suggestIdeas", {}],
  ["suggestOpenings", { idea }],
  ["draftFromIdea", { idea, opening: "Hi" }],
  ["suggestTimes", {}],
  ["reviewDraft", { media: [], targets: [], text: "Sale" }],
  ["autoDraft", {}],
]

const invoke = (procedure: any, input: object) =>
  call(procedure, input, {
    context: {
      headers: new Headers({ Authorization: "Bearer cbx_ws_fixture" }),
    },
  })

beforeEach(() => {
  vi.clearAllMocks()
  isWorkspaceScheduledForDeletion.mockReturnValue(false)
  getAccessState.mockResolvedValue({ blocked: false })
  isAtLimit.mockResolvedValue(false)
  assertApiNotRateLimited.mockResolvedValue(undefined)
  findWorkspaceByTokenHash.mockResolvedValue({
    workspace: { id: "ws-1", ownerId: "owner-1" },
    apiToken: { id: "token-1", permission: "full", scopes: ["contacts"] },
  })
})

describe("real router: Posts AI studio scope wiring", () => {
  test.each(
    STUDIO_ROUTES,
  )("a contacts-scoped token is denied %s with FORBIDDEN", async (name, input) => {
    await expect(
      invoke(socialPostsAiPublicRouter[name], input),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'posts' scope",
    })
  })
})
