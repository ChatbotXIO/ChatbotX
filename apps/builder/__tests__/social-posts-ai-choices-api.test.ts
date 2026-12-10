// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

type Handler = (args: {
  context: Record<string, unknown>
  input: Record<string, unknown>
}) => Promise<unknown>

type Captured = {
  route: { method: string; path: string; description?: string }
  handler?: Handler
  scope: string
}

const h = vi.hoisted(() => {
  const captured: Captured[] = []
  const makeProcedure = (route: Captured["route"], scope: string) => {
    const record: Captured = { route, scope }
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
    captured,
    choices: vi.fn(),
    update: vi.fn(),
    apiForScope: (scope: string) => ({
      route: (route: Captured["route"]) => makeProcedure(route, scope),
    }),
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope: h.apiForScope }))
vi.mock("@chatbotx.io/business", () => ({
  aiMediaJobService: {},
  postAiChoiceService: { choices: h.choices, update: h.update },
  resolvePostAiModel: vi.fn(),
  socialPostAiStatusService: { get: vi.fn() },
  socialPostDraftService: {},
  socialPostStudioService: {},
}))
vi.mock("@chatbotx.io/ai/post-studio", () => ({}))
vi.mock("@chatbotx.io/ai/translation", () => ({
  TranslationIntegrationUnavailableError: class extends Error {},
  resolveTranslationModel: vi.fn(),
}))
vi.mock("@/features/social-posts-ai/lib/generate-post-text", () => ({
  generatePostText: vi.fn(),
}))

await import("@/features/social-posts-ai/api/public")
const { updateAiChoicesFields } = await import(
  "@/features/social-posts-ai/schema"
)
const { postAiCatalog } = await import("@chatbotx.io/ai/models")

const findProcedure = (method: string) => {
  const found = h.captured.find(
    (p) => p.route.method === method && p.route.path === "/v1/posts/ai/choices",
  )
  if (!found?.handler) {
    throw new Error(`${method} /v1/posts/ai/choices is not registered`)
  }
  return { handler: found.handler, scope: found.scope }
}
const find = (method: string) => findProcedure(method).handler
const workspace = { id: "ws-1", ownerId: "owner-1", targetCountry: "VN" }
const context = { apiToken: { id: "tok-1" }, workspace }

beforeEach(() => {
  vi.clearAllMocks()
})

describe("getAiChoices", () => {
  test("returns the service's answer for the token's workspace, with the AI package's model catalog", async () => {
    h.choices.mockResolvedValue({ write: { current: null } })

    const result = await find("GET")({ context, input: {} })

    expect(result).toEqual({ write: { current: null } })
    expect(h.choices).toHaveBeenCalledWith({
      catalog: postAiCatalog,
      workspaceId: "ws-1",
    })
  })
})

describe("updateAiChoices", () => {
  test("changing the workspace's paid AI needs the settings scope; reading needs posts", () => {
    expect(findProcedure("PUT").scope).toBe("settings")
    expect(findProcedure("GET").scope).toBe("posts")
  })

  test("saves one task for the token's workspace; the workspace is never taken from the input", async () => {
    h.update.mockResolvedValue(true)

    const result = await find("PUT")({
      context,
      input: updateAiChoicesFields.parse({
        integrationId: "openai",
        model: "tts-1",
        task: "voice",
        voice: "nova",
      }),
    })

    expect(result).toEqual({ saved: true })
    expect(h.update).toHaveBeenCalledWith({
      catalog: postAiCatalog,
      choice: { integrationId: "openai", model: "tts-1", voice: "nova" },
      onlyIfUnset: undefined,
      task: "voice",
      workspaceId: "ws-1",
    })
  })

  test("answers whether the conditional write wrote", async () => {
    h.update.mockResolvedValue(false)

    const result = await find("PUT")({
      context,
      input: updateAiChoicesFields.parse({
        integrationId: "gemini",
        model: "m",
        onlyIfUnset: true,
        task: "write",
      }),
    })

    expect(result).toEqual({ saved: false })
    expect(h.update).toHaveBeenCalledWith(
      expect.objectContaining({ onlyIfUnset: true }),
    )
  })

  test("the request refuses an unknown task, an over-long voice and unknown keys", () => {
    const base = { integrationId: "openai", model: "m", task: "write" }

    expect(
      updateAiChoicesFields.safeParse({ ...base, task: "music" }).success,
    ).toBe(false)
    expect(
      updateAiChoicesFields.safeParse({ ...base, voice: "x".repeat(65) })
        .success,
    ).toBe(false)
    expect(updateAiChoicesFields.safeParse({ ...base, extra: 1 }).success).toBe(
      false,
    )
    expect(
      updateAiChoicesFields.safeParse({ ...base, model: "" }).success,
    ).toBe(false)
  })
})
