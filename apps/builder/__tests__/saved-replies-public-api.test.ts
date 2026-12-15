import { beforeEach, describe, expect, test, vi } from "vitest"

type RouteConfig = {
  method: string
  path: string
  summary: string
  tags: string[]
  successStatus?: number
}

type CapturedProcedure = {
  route: RouteConfig
  handler?: (...args: any[]) => any
}

const { workspaceTokenAuthAPIForScope, capturedProcedures } = vi.hoisted(() => {
  const capturedProcedures: CapturedProcedure[] = []

  const makeProcedure = (route: RouteConfig) => {
    const record: CapturedProcedure = { route }
    capturedProcedures.push(record)

    const chain = {
      input: vi.fn(() => chain),
      output: vi.fn(() => chain),
      errors: vi.fn(() => chain),
      handler: vi.fn((fn: (...args: any[]) => any) => {
        record.handler = fn
        return { handler: fn }
      }),
    }
    return chain
  }

  const workspaceTokenAuthAPI = {
    route: vi.fn((config: RouteConfig) => makeProcedure(config)),
  }

  return {
    workspaceTokenAuthAPIForScope: vi.fn(
      (_scope: string) => workspaceTokenAuthAPI,
    ),
    capturedProcedures,
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope }))

const savedReplyService = {
  findByIdOrFail: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
}
vi.mock("@chatbotx.io/business", () => ({
  isBillingEnabled: async () => false,
  savedReplyService,
}))

const listSavedReplies = vi.fn()
vi.mock("../src/features/saved-replies/queries", () => ({
  listSavedReplies,
}))

await import("@/features/saved-replies/api/public")

const findProcedure = (method: string, path: string) => {
  const found = capturedProcedures.find(
    (p) => p.route.method === method && p.route.path === path,
  )
  if (!found) {
    throw new Error(`No procedure registered for ${method} ${path}`)
  }
  return found
}

const scopeArgAtImport = workspaceTokenAuthAPIForScope.mock.calls[0]?.[0]
const context = { workspace: { id: "ws-1", ownerId: "owner-1" } }

beforeEach(() => {
  vi.clearAllMocks()
})

test("registers the saved-replies public router under the inbox scope", () => {
  expect(scopeArgAtImport).toBe("inbox")
})

describe("GET /v1/saved-replies/{id}", () => {
  const procedure = findProcedure("GET", "/v1/saved-replies/{id}")

  test("delegates to savedReplyService.findByIdOrFail", async () => {
    savedReplyService.findByIdOrFail.mockResolvedValueOnce({ id: "1" })

    const result = await procedure.handler?.({ context, input: { id: "1" } })

    expect(savedReplyService.findByIdOrFail).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "1",
    })
    expect(result).toEqual({ id: "1" })
  })
})

describe("POST /v1/saved-replies", () => {
  const procedure = findProcedure("POST", "/v1/saved-replies")

  test("delegates to savedReplyService.create", async () => {
    savedReplyService.create.mockResolvedValueOnce({ id: "1" })

    const result = await procedure.handler?.({
      context,
      input: { shortcut: "/hi", text: "Hello!" },
    })

    expect(savedReplyService.create).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      shortcut: "/hi",
      text: "Hello!",
    })
    expect(result).toEqual({ id: "1" })
  })
})

describe("POST /v1/saved-replies with images", () => {
  const procedure = findProcedure("POST", "/v1/saved-replies")

  test("passes the ordered image ids to the service", async () => {
    savedReplyService.create.mockResolvedValueOnce({ id: "1", images: [] })

    await procedure.handler?.({
      context,
      input: { shortcut: "sp", text: "", imageFileIds: ["11", "12"] },
    })

    expect(savedReplyService.create).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      shortcut: "sp",
      text: "",
      imageFileIds: ["11", "12"],
    })
  })
})

describe("createSavedReplyRequest", () => {
  test("accepts images without text", async () => {
    const { createSavedReplyRequest } = await import(
      "@/features/saved-replies/schema/mutation"
    )
    expect(
      createSavedReplyRequest.safeParse({
        shortcut: "sp",
        text: "",
        imageFileIds: ["11"],
      }).success,
    ).toBe(true)
  })

  test("rejects a reply with neither text nor images", async () => {
    const { createSavedReplyRequest } = await import(
      "@/features/saved-replies/schema/mutation"
    )
    expect(
      createSavedReplyRequest.safeParse({ shortcut: "sp", text: " " }).success,
    ).toBe(false)
  })

  test("rejects more than 10 images", async () => {
    const { createSavedReplyRequest } = await import(
      "@/features/saved-replies/schema/mutation"
    )
    expect(
      createSavedReplyRequest.safeParse({
        shortcut: "sp",
        imageFileIds: Array.from({ length: 11 }, (_, index) => `${index + 1}`),
      }).success,
    ).toBe(false)
  })
})

describe("editSavedReplyRequest", () => {
  test("accepts a rename that leaves text and images out", async () => {
    const { editSavedReplyRequest } = await import(
      "@/features/saved-replies/schema/mutation"
    )
    const parsed = editSavedReplyRequest.safeParse({ shortcut: "renamed" })
    expect(parsed.success).toBe(true)
    expect(parsed.data).toEqual({ shortcut: "renamed" })
  })
})

describe("buildSavedReplyFormSchema", () => {
  test("reports a missing text or image with the given message", async () => {
    const { buildSavedReplyFormSchema } = await import(
      "@/features/saved-replies/schema/mutation"
    )
    const parsed = buildSavedReplyFormSchema("Thiếu chữ hoặc ảnh").safeParse({
      shortcut: "sp",
      text: "",
      imageFileIds: [],
    })
    expect(parsed.error?.issues[0]?.message).toBe("Thiếu chữ hoặc ảnh")
  })
})

describe("PUT /v1/saved-replies/{id}", () => {
  const procedure = findProcedure("PUT", "/v1/saved-replies/{id}")

  test("delegates to savedReplyService.update", async () => {
    savedReplyService.update.mockResolvedValueOnce({ id: "1" })

    const result = await procedure.handler?.({
      context,
      input: { id: "1", shortcut: "/hi", text: "Updated" },
    })

    expect(savedReplyService.update).toHaveBeenCalledWith(
      { workspaceId: "ws-1", id: "1" },
      { shortcut: "/hi", text: "Updated" },
    )
    expect(result).toEqual({ id: "1" })
  })
})

describe("DELETE /v1/saved-replies/{id}", () => {
  const procedure = findProcedure("DELETE", "/v1/saved-replies/{id}")

  test("delegates to savedReplyService.delete", async () => {
    await procedure.handler?.({ context, input: { id: "1" } })

    expect(savedReplyService.delete).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "1",
    })
  })
})
