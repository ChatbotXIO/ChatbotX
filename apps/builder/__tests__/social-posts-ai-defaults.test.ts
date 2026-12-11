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
    captured,
    status: vi.fn(),
    api: { route: vi.fn((route: Captured["route"]) => makeProcedure(route)) },
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope: () => h.api }))
vi.mock("@chatbotx.io/business", () => ({
  aiMediaJobService: {},
  socialPostAiStatusService: { get: h.status },
}))
vi.mock("@/features/social-posts-ai/lib/generate-post-text", () => ({
  generatePostText: vi.fn(),
}))
vi.mock("@/features/social-posts-ai/lib/studio", () => ({
  autoDraftFor: vi.fn(),
  createDraftPostFor: vi.fn(),
  draftFromIdeaFor: vi.fn(),
  reviewDraftFor: vi.fn(),
  suggestIdeasFor: vi.fn(),
  suggestOpeningsFor: vi.fn(),
  suggestTimesFor: vi.fn(),
}))

await import("@/features/social-posts-ai/api/public")
const { generatePostTextRequest, getStatusFields } = await import(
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

beforeEach(() => {
  vi.clearAllMocks()
})

describe("getStatus", () => {
  test("reads the workspace's status with no input and no model call", async () => {
    h.status.mockResolvedValue({ pageProfile: "ready" })
    const status = find("GET", "/v1/posts/ai/status")

    const result = await status.handler({
      context: { workspace: { id: "ws-1" } },
      input: getStatusFields.parse({}),
    })

    expect(h.status).toHaveBeenCalledWith("ws-1")
    expect(result).toEqual({ pageProfile: "ready" })
    expect(status.route.description).toContain("Free")
  })

  test("takes no input at all", () => {
    expect(getStatusFields.safeParse({ extra: 1 }).success).toBe(false)
  })
})

describe("generate keeps working with the server's defaults", () => {
  test("no longer answers 409 aiModelNotChosen: an unchosen AI is chosen, none connected is aiNotConnected with a fix", () => {
    const generate = find("POST", "/v1/posts/ai/generate")

    expect(generate.errors).not.toHaveProperty("aiModelNotChosen")
    expect(generate.errors?.aiNotConnected).toMatchObject({
      status: 409,
      data: expect.anything(),
    })
    expect(generate.route.description).not.toContain("aiModelNotChosen")
    expect(generate.route.description).toContain("aiNotConnected")
  })

  test("still needs its idempotencyKey (its old contract)", () => {
    expect(
      generatePostTextRequest.safeParse({ brief: "x", mode: "write" }).success,
    ).toBe(false)
  })
})
