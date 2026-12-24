// @vitest-environment node

import { ChatbotXException } from "@chatbotx.io/business/errors"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  isSuperAdmin: vi.fn(),
  scheduleAsPlatformAdmin: vi.fn(),
  cancelAsPlatformAdmin: vi.fn(),
  findOrFail: vi.fn(),
  isDatabaseError: vi.fn().mockReturnValue(false),
  getCurrentUserId: vi.fn().mockResolvedValue("admin-1"),
  getAllWorkspaceMembers: vi.fn(),
  checkWorkspaceOwnerAccess: vi.fn().mockResolvedValue(null),
}))

vi.mock("@chatbotx.io/business", () => ({
  isSuperAdmin: mocks.isSuperAdmin,
  workspaceRemovalService: {
    scheduleAsPlatformAdmin: mocks.scheduleAsPlatformAdmin,
    cancelAsPlatformAdmin: mocks.cancelAsPlatformAdmin,
  },
}))

vi.mock("@chatbotx.io/business/audit", () => ({
  getAuditActor: () => undefined,
  withAuditContext: (_actor: unknown, fn: () => unknown) => fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  findOrFail: mocks.findOrFail,
  isDatabaseError: mocks.isDatabaseError,
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  userModel: {},
}))

vi.mock("@/features/workspace-members/queries", () => ({
  getAllWorkspaceMembers: mocks.getAllWorkspaceMembers,
}))

vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserId: mocks.getCurrentUserId,
}))

vi.mock("@/lib/tenant/request-tenant", () => ({
  canOpenWorkspaceOnHost: vi.fn(),
  resolveRequestTenantId: vi.fn(),
}))

vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "203.0.113.9",
}))

vi.mock("@/lib/workspace/authorize-workspace-access", () => ({
  checkWorkspaceOwnerAccess: mocks.checkWorkspaceOwnerAccess,
  workspaceAccessDenialException: (reason: string) => new Error(reason),
}))

vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers({ "user-agent": "vitest", "x-forwarded-for": "203.0.113.9" }),
}))

vi.mock("@/lib/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn() },
}))

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(() => Promise.resolve((key: string) => key)),
}))

const {
  cancelAdminWorkspaceDeletionAction,
  scheduleAdminWorkspaceDeletionAction,
} = await import(
  "../src/features/admin-workspaces/actions/workspace-deletion.action"
)

const cases = [
  {
    name: "scheduleAdminWorkspaceDeletionAction",
    action: scheduleAdminWorkspaceDeletionAction,
    serviceMethod: mocks.scheduleAsPlatformAdmin,
  },
  {
    name: "cancelAdminWorkspaceDeletionAction",
    action: cancelAdminWorkspaceDeletionAction,
    serviceMethod: mocks.cancelAsPlatformAdmin,
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isSuperAdmin.mockResolvedValue(true)
  mocks.findOrFail.mockResolvedValue({
    id: "admin-1",
    mustChangePassword: false,
  })
  mocks.scheduleAsPlatformAdmin.mockResolvedValue(undefined)
  mocks.cancelAsPlatformAdmin.mockResolvedValue(undefined)
})

describe.each(cases)("$name", ({ action, serviceMethod }) => {
  test("acts as the signed-in admin on the bound workspace", async () => {
    const result = await action("123")

    expect(result.serverError).toBeUndefined()
    expect(serviceMethod).toHaveBeenCalledWith({
      actorId: "admin-1",
      workspaceId: "123",
    })
  })

  test("rejects a caller who is not a platform administrator", async () => {
    mocks.isSuperAdmin.mockResolvedValue(false)

    const result = await action("123")

    expect(result.serverError).toBeTruthy()
    expect(serviceMethod).not.toHaveBeenCalled()
  })

  test.each([
    ["workspaceDeletionStarted", "workspace.deletion.alreadyStarted"],
    [
      "workspaceOwnerDeletionPending",
      "platformAdmin.workspaces.ownerDeletionPending",
    ],
  ])("translates %s", async (code, message) => {
    serviceMethod.mockRejectedValue(new ChatbotXException("raw", code, 409))

    const result = await action("123")

    expect(result.serverError).toBe(message)
  })

  test("passes any other refusal through", async () => {
    serviceMethod.mockRejectedValue(
      new ChatbotXException("Workspace not found", "notFound", 404),
    )

    const result = await action("123")

    expect(result.serverError).toBe("Workspace not found")
  })
})
