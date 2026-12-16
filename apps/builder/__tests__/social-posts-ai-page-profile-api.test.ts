// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

type Handler = (args: {
  context: Record<string, unknown>
  input: Record<string, unknown>
}) => Promise<unknown>

type Captured = {
  route: {
    method: string
    path: string
    description?: string
    successStatus?: number
  }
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
    captured,
    assertDestination: vi.fn(),
    get: vi.fn(),
    rebuild: vi.fn(),
    update: vi.fn(),
    api: { route: vi.fn((route: Captured["route"]) => makeProcedure(route)) },
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope: () => h.api }))
vi.mock("@chatbotx.io/business", () => ({
  EMPTY_PAGE_PROFILE_DATA: {
    commonQuestions: { sources: [], value: [] },
    contact: { editedByUser: false, sources: [], value: "" },
    language: null,
    sells: { editedByUser: false, sources: [], value: "" },
    voice: { editedByUser: false, sources: [], value: "" },
  },
  aiMediaJobService: {},
  publishDestinationProfileService: {
    assertDestination: h.assertDestination,
    get: h.get,
    rebuild: h.rebuild,
    update: h.update,
  },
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
const {
  getPageProfileFields,
  rebuildPageProfileFields,
  updatePageProfileRequest,
  PAGE_PROFILE_FIELD_MAX_CHARS,
} = await import("@/features/social-posts-ai/page-profile-schema")

const find = (method: string, path: string) => {
  const found = h.captured.find(
    (p) => p.route.method === method && p.route.path === path,
  )
  if (!found?.handler) {
    throw new Error(`${method} ${path} is not registered`)
  }
  return found
}
const PATH = "/v1/posts/ai/page-profile"
const workspace = { id: "ws-1", ownerId: "owner-1", targetCountry: "VN" }
const context = { apiToken: { id: "tok-1" }, workspace }
const BUILT_AT = new Date("2026-12-04T10:00:00.000Z")
const field = (value: string, editedByUser = false) => ({
  editedByUser,
  sources: editedByUser ? [] : ["posts"],
  value,
})
const stored = (over: Record<string, unknown> = {}) => ({
  builtAt: BUILT_AT,
  data: {
    commonQuestions: { sources: ["comments"], value: ["Do you ship?"] },
    contact: field("[ADDRESS]"),
    language: "vi",
    sells: field("Salted coffee"),
    voice: field("Friendly"),
  },
  instructions: ["No emoji"],
  status: "ready",
  ...over,
})

beforeEach(() => {
  vi.resetAllMocks()
})

describe("getPageProfile", () => {
  test("checks the destination belongs to the token's workspace before reading, and the id comes from the request only", async () => {
    h.get.mockResolvedValue(stored())

    const result = await find("GET", PATH).handler?.({
      context,
      input: getPageProfileFields.parse({ destinationId: "123" }),
    })

    const ref = { publishDestinationId: "123", workspaceId: "ws-1" }
    expect(h.assertDestination).toHaveBeenCalledWith(ref)
    expect(h.get).toHaveBeenCalledWith(ref)
    expect(h.rebuild).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      builtAt: BUILT_AT,
      destinationId: "123",
      instructions: ["No emoji"],
      sells: { value: "Salted coffee" },
      status: "ready",
    })
  })

  test("a destination of another workspace is a 404 and nothing is read", async () => {
    h.assertDestination.mockRejectedValue(new Error("notFound"))

    await expect(
      find("GET", PATH).handler?.({ context, input: { destinationId: "999" } }),
    ).rejects.toThrow("notFound")
    expect(h.get).not.toHaveBeenCalled()
  })

  test("a destination with no profile yet is notRead and empty", async () => {
    h.get.mockResolvedValue(null)

    const result = await find("GET", PATH).handler?.({
      context,
      input: { destinationId: "123" },
    })

    expect(result).toMatchObject({
      builtAt: null,
      instructions: [],
      sells: { editedByUser: false, value: "" },
      status: "notRead",
    })
  })

  test("a row a seller's edit created before any build is building, whatever its placeholder status", async () => {
    h.get.mockResolvedValue(stored({ builtAt: null, status: "thin" }))

    const result = await find("GET", PATH).handler?.({
      context,
      input: { destinationId: "123" },
    })

    expect(result).toMatchObject({ builtAt: null, status: "building" })
  })

  test("a first build that failed is failed; a built profile keeps its thin status", async () => {
    h.get.mockResolvedValueOnce(stored({ builtAt: null, status: "failed" }))
    h.get.mockResolvedValueOnce(stored({ status: "thin" }))

    const failed = await find("GET", PATH).handler?.({
      context,
      input: { destinationId: "123" },
    })
    const thin = await find("GET", PATH).handler?.({
      context,
      input: { destinationId: "123" },
    })

    expect(failed).toMatchObject({ status: "failed" })
    expect(thin).toMatchObject({ status: "thin" })
  })
})

describe("updatePageProfile", () => {
  test("sends the sent fields and instructions for the token's workspace and returns the profile with the edited field marked", async () => {
    h.update.mockResolvedValue(
      stored({
        data: { ...stored().data, sells: field("Pastries", true) },
        instructions: ["No emoji", "Always give the address"],
      }),
    )

    const result = await find("PATCH", PATH).handler?.({
      context,
      input: updatePageProfileRequest.parse({
        destinationId: "123",
        fields: { sells: "Pastries" },
        instructions: ["No emoji", "Always give the address"],
      }),
    })

    expect(h.update).toHaveBeenCalledWith(
      { publishDestinationId: "123", workspaceId: "ws-1" },
      {
        instructions: ["No emoji", "Always give the address"],
        sells: "Pastries",
      },
    )
    expect(result).toMatchObject({
      instructions: ["No emoji", "Always give the address"],
      sells: { editedByUser: true, value: "Pastries" },
    })
  })

  test("a destination of another workspace is a 404 from the service", async () => {
    h.update.mockRejectedValue(new Error("notFound"))

    await expect(
      find("PATCH", PATH).handler?.({
        context,
        input: { destinationId: "999", instructions: ["x"] },
      }),
    ).rejects.toThrow("notFound")
  })

  test("is refused (422) with more than 20 instructions", () => {
    const parsed = updatePageProfileRequest.safeParse({
      destinationId: "123",
      instructions: Array.from({ length: 21 }, (_, index) => `note ${index}`),
    })

    expect(parsed.success).toBe(false)
  })

  test("accepts 20 instructions of 120 characters, and an empty list that clears them", () => {
    expect(
      updatePageProfileRequest.safeParse({
        destinationId: "123",
        instructions: Array.from({ length: 20 }, () => "a".repeat(120)),
      }).success,
    ).toBe(true)
    expect(
      updatePageProfileRequest.safeParse({
        destinationId: "123",
        instructions: [],
      }).success,
    ).toBe(true)
  })

  test("is refused (422) when one instruction is longer than 120 characters or empty", () => {
    for (const note of ["a".repeat(121), "   "]) {
      expect(
        updatePageProfileRequest.safeParse({
          destinationId: "123",
          instructions: [note],
        }).success,
      ).toBe(false)
    }
  })

  test("accepts an empty field, which clears it", () => {
    const parsed = updatePageProfileRequest.safeParse({
      destinationId: "123",
      fields: { contact: "  " },
    })

    expect(parsed.success && parsed.data.fields).toEqual({ contact: "" })
  })

  test("is refused when it changes nothing, a field that is too long or an unknown key", () => {
    const base = { destinationId: "123" }
    for (const body of [
      base,
      { ...base, fields: {} },
      {
        ...base,
        fields: { voice: "a".repeat(PAGE_PROFILE_FIELD_MAX_CHARS + 1) },
      },
      { ...base, fields: { language: "vi" } },
      { ...base, instructions: ["x"], extra: 1 },
    ]) {
      expect(updatePageProfileRequest.safeParse(body).success).toBe(false)
    }
  })

  test("the workspace is never taken from the input", () => {
    expect(
      updatePageProfileRequest.safeParse({
        destinationId: "123",
        instructions: ["x"],
        workspaceId: "other",
      }).success,
    ).toBe(false)
  })
})

describe("rebuildPageProfile", () => {
  const REBUILD = `${PATH}/rebuild`

  test("answers 202", () => {
    expect(find("POST", REBUILD).route.successStatus).toBe(202)
  })

  test("checks the destination, then queues one build of it", async () => {
    const result = await find("POST", REBUILD).handler?.({
      context,
      input: rebuildPageProfileFields.parse({ destinationId: "123" }),
    })

    const ref = { publishDestinationId: "123", workspaceId: "ws-1" }
    expect(result).toEqual({ queued: true })
    expect(h.assertDestination).toHaveBeenCalledWith(ref)
    expect(h.rebuild).toHaveBeenCalledTimes(1)
    expect(h.rebuild).toHaveBeenCalledWith(ref)
  })

  test("a destination of another workspace is a 404 and nothing is queued", async () => {
    h.assertDestination.mockRejectedValue(new Error("notFound"))

    await expect(
      find("POST", REBUILD).handler?.({
        context,
        input: { destinationId: "999" },
      }),
    ).rejects.toThrow("notFound")
    expect(h.rebuild).not.toHaveBeenCalled()
  })

  test("the edit and the rebuild are refused in an expired workspace and to a read-only token; the read is open", async () => {
    const { isReadOnlyTokenAllowedMethod, isWorkspaceMutationMethod } =
      await import("@/lib/workspace/authorize-workspace-access")

    expect(isWorkspaceMutationMethod("PATCH")).toBe(true)
    expect(isWorkspaceMutationMethod("POST")).toBe(true)
    expect(isWorkspaceMutationMethod("GET")).toBe(false)
    expect(isReadOnlyTokenAllowedMethod("PATCH", PATH)).toBe(false)
    expect(isReadOnlyTokenAllowedMethod("POST", REBUILD)).toBe(false)
    expect(isReadOnlyTokenAllowedMethod("GET", PATH)).toBe(true)
  })
})
