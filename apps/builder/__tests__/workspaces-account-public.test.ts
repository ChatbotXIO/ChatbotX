// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

type Handler = (args: {
  context: { user: { id: string } }
  input: Record<string, unknown>
}) => Promise<unknown>

const { captured, makeApi } = vi.hoisted(() => {
  const captured: Record<string, Handler> = {}
  const makeApi = () => ({
    route: (config: { method: string; path: string }) => {
      const chain = {
        input: () => chain,
        output: () => chain,
        errors: () => chain,
        handler: (fn: Handler) => {
          captured[`${config.method} ${config.path}`] = fn
          return { handler: fn }
        },
      }
      return chain
    },
  })
  return { captured, makeApi }
})

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  update: vi.fn(async (input: { id: string }) => ({ id: input.id })),
  scheduleDeletion: vi.fn(),
  tenant: vi.fn(async () => "tenant-a"),
  visible: vi.fn(
    (workspaceTenant: string, hostTenant: string) =>
      workspaceTenant === hostTenant,
  ),
  ownerAccess: vi.fn(async () => null as string | null),
}))

vi.mock("@/orpc", () => ({ accountTokenAPIForScope: () => makeApi() }))
vi.mock("@/lib/orpc/mcp-annotations", () => ({
  mcpSpec: (spec: unknown) => spec,
}))
vi.mock("@/lib/orpc/orpc-error-helper", () => ({
  possibleErrorsOnCreatingWorkspace: {},
  possibleErrorsOnFindingResource: {},
  possibleErrorsOnListingResource: {},
  possibleErrorsOnMutatingResource: {},
}))
vi.mock("@/lib/tenant/request-tenant", () => ({
  resolveRequestTenantId: mocks.tenant,
  isWorkspaceVisibleOnHost: mocks.visible,
}))
vi.mock("@/lib/workspace/authorize-workspace-access", () => ({
  checkWorkspaceOwnerAccess: mocks.ownerAccess,
  workspaceAccessDenialException: (reason: string) =>
    new Error(`denied:${reason}`),
}))
vi.mock("@chatbotx.io/business", () => ({
  isWorkspaceScheduledForDeletion: (w: { scheduledDeletionAt?: Date | null }) =>
    Boolean(w.scheduledDeletionAt),
  workspaceService: {
    find: mocks.find,
    update: mocks.update,
    scheduleDeletion: mocks.scheduleDeletion,
  },
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  notFoundException: (message: string) => new Error(`notFound:${message}`),
  conflictException: (_message: string, code: string) =>
    new Error(`conflict:${code}`),
}))

await import("../src/features/workspaces/api/account-public")

const RENAME = "PUT /v1/workspaces/{id}"
const GET = "GET /v1/workspaces/{id}"
const DELETE = "DELETE /v1/workspaces/{id}"
const caller = { user: { id: "owner-1" } }
const workspace = (overrides = {}) => ({
  id: "ws-1",
  ownerId: "owner-1",
  tenantId: "tenant-a",
  scheduledDeletionAt: null,
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.ownerAccess.mockResolvedValue(null)
  mocks.find.mockResolvedValue(workspace())
})

describe("account workspaces ownership", () => {
  test.each([
    ["a missing workspace", undefined],
    ["a workspace owned by someone else", workspace({ ownerId: "other" })],
    ["a workspace on another tenant", workspace({ tenantId: "tenant-b" })],
  ])("get/rename/delete answer 404 for %s", async (_name, row) => {
    mocks.find.mockResolvedValue(row)
    for (const route of [GET, RENAME, DELETE]) {
      await expect(
        captured[route]({
          context: caller,
          input: { id: "ws-1", name: "x" },
        }),
      ).rejects.toThrow("notFound")
    }
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.scheduleDeletion).not.toHaveBeenCalled()
  })
})

describe("rename access gate (invariant 14)", () => {
  test("renames an accessible workspace", async () => {
    await captured[RENAME]({
      context: caller,
      input: { id: "ws-1", name: "N" },
    })
    expect(mocks.update).toHaveBeenCalledWith({
      id: "ws-1",
      data: { name: "N" },
    })
  })

  test("a blocked, trial-expired or over-limit owner cannot rename", async () => {
    mocks.ownerAccess.mockResolvedValue("trialExpired")
    await expect(
      captured[RENAME]({ context: caller, input: { id: "ws-1", name: "N" } }),
    ).rejects.toThrow("denied:trialExpired")
    expect(mocks.update).not.toHaveBeenCalled()
  })

  test("a workspace scheduled for deletion cannot be renamed", async () => {
    mocks.find.mockResolvedValue(workspace({ scheduledDeletionAt: new Date() }))
    await expect(
      captured[RENAME]({ context: caller, input: { id: "ws-1", name: "N" } }),
    ).rejects.toThrow("workspaceScheduledForDeletion")
    expect(mocks.update).not.toHaveBeenCalled()
  })

  test("delete stays allowed for an access-denied owner", async () => {
    mocks.ownerAccess.mockResolvedValue("trialExpired")
    mocks.scheduleDeletion.mockResolvedValue({ id: "ws-1" })
    await captured[DELETE]({ context: caller, input: { id: "ws-1" } })
    expect(mocks.scheduleDeletion).toHaveBeenCalledTimes(1)
  })
})
