// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

/**
 * An account that asked for deletion keeps a readable session for up to 5
 * minutes (cookie cache). Only the session and the user read are mocked: both
 * gates under test are the real ones.
 */
const mocks = vi.hoisted(() => ({
  findOrFail: vi.fn(),
  findUserById: vi.fn(),
  getSession: vi.fn(),
  requestAccountDeletion: vi.fn(),
}))

vi.mock("@/lib/auth/auth", () => ({
  auth: { api: { getSession: mocks.getSession } },
}))
vi.mock("next/headers", () => ({ headers: async () => new Headers() }))
vi.mock("server-only", () => ({}))
vi.mock("@chatbotx.io/database/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/database/client")>()),
  findOrFail: mocks.findOrFail,
}))
vi.mock("@chatbotx.io/business", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/business")>()),
  userService: {
    findById: mocks.findUserById,
    requestAccountDeletion: mocks.requestAccountDeletion,
  },
}))
vi.mock("@/lib/log", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const { call } = await import("@orpc/server")
const { authActionClient } = await import("@/lib/safe-action")
const { requestAccountDeletion } = await import(
  "@/features/account-deletion/actions/request-account-deletion"
)
const { authMiddleware } = await import("@/middlewares/auth")
const { base } = await import("@/middlewares/context")

const PENDING_MESSAGE = "Account deletion is pending"

const handler = vi.fn(async () => "handled")
const action = authActionClient.action(handler)
const api = base.use(authMiddleware)

/** `undefined` is a procedure with no `.route()` at all. */
const procedureWith = (
  method: "DELETE" | "GET" | "HEAD" | "PATCH" | "POST" | "PUT" | undefined,
) => (method ? api.route({ method }).handler(handler) : api.handler(handler))

// `/rpc` POSTs every call, whatever method the procedure declares.
const callProcedure = (method: Parameters<typeof procedureWith>[0]) =>
  call(procedureWith(method), undefined, {
    context: { headers: new Headers(), url: "http://localhost/rpc" },
  })

const setDatabaseUser = (deletionRequestedAt: Date | null) => {
  const user = { id: "u-1", mustChangePassword: false, deletionRequestedAt }
  mocks.findOrFail.mockResolvedValue(user)
  mocks.findUserById.mockResolvedValue(user)
}

beforeEach(() => {
  vi.clearAllMocks()
  // The cached session knows nothing about the deletion request.
  mocks.getSession.mockResolvedValue({
    session: { id: "s-1" },
    user: { id: "u-1", mustChangePassword: false },
  })
})

describe("account pending deletion, session still readable", () => {
  beforeEach(() => setDatabaseUser(new Date()))

  test("a server action is refused", async () => {
    const result = await action()

    expect(result?.serverError).toBe(PENDING_MESSAGE)
    expect(handler).not.toHaveBeenCalled()
  })

  test("repeating the deletion request succeeds", async () => {
    const result = await requestAccountDeletion({ confirmation: "DELETE" })

    expect(result?.serverError).toBeUndefined()
    expect(result?.data).toEqual({ status: "success" })
    expect(mocks.requestAccountDeletion).toHaveBeenCalledWith({
      actor: { userId: "u-1" },
      userId: "u-1",
    })
  })

  test("repeating the deletion request still needs a changed password", async () => {
    mocks.findOrFail.mockResolvedValue({
      id: "u-1",
      mustChangePassword: true,
      deletionRequestedAt: new Date(),
    })

    const result = await requestAccountDeletion({ confirmation: "DELETE" })

    expect(result?.serverError).toBe("Password change required")
    expect(mocks.requestAccountDeletion).not.toHaveBeenCalled()
  })

  test.each([
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    undefined,
  ] as const)("a procedure declaring %s is refused", async (method) => {
    await expect(callProcedure(method)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: PENDING_MESSAGE,
    })
    expect(mocks.findUserById).toHaveBeenCalledWith("u-1")
    expect(handler).not.toHaveBeenCalled()
  })

  test.each([
    "GET",
    "HEAD",
  ] as const)("a procedure declaring %s passes without reading the user", async (method) => {
    await expect(callProcedure(method)).resolves.toBe("handled")
    expect(mocks.findUserById).not.toHaveBeenCalled()
    expect(mocks.findOrFail).not.toHaveBeenCalled()
  })
})

describe("normal account", () => {
  beforeEach(() => setDatabaseUser(null))

  test("a server action passes", async () => {
    const result = await action()

    expect(result?.data).toBe("handled")
  })

  test.each([
    "GET",
    "POST",
    "DELETE",
    undefined,
  ] as const)("a procedure declaring %s passes", async (method) => {
    await expect(callProcedure(method)).resolves.toBe("handled")
  })
})

test("a write is UNAUTHORIZED when the user row is gone", async () => {
  mocks.findUserById.mockResolvedValue(undefined)

  await expect(callProcedure("POST")).rejects.toMatchObject({
    code: "UNAUTHORIZED",
  })
  expect(handler).not.toHaveBeenCalled()
})
