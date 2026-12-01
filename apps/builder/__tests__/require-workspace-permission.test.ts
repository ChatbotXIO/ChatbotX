// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockGetCurrentUserAndTargetWorkspace, mockNotFound } = vi.hoisted(
  () => ({
    mockGetCurrentUserAndTargetWorkspace: vi.fn(),
    mockNotFound: vi.fn(() => {
      throw new Error("not found")
    }),
  }),
)

vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: mockGetCurrentUserAndTargetWorkspace,
}))

vi.mock("next/navigation", () => ({
  notFound: mockNotFound,
}))

const mockEnforceNotScheduled = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock("@/lib/workspace/require-not-scheduled-for-deletion", () => ({
  enforceWorkspaceNotScheduledForDeletionFromRequest: mockEnforceNotScheduled,
}))

const {
  requireContactsAccess,
  resolveGuardedWorkspaceId,
  resolveMemberGuardedWorkspace,
} = await import("../src/lib/auth/require-workspace-permission")

const basePermissions = {
  superAdmin: false,
  analytics: false,
  flows: false,
  contacts: false,
  onlyAssignedContacts: false,
  emailAndPhone: false,
  broadcast: false,
  ecommerce: false,
}

describe("requireContactsAccess", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("allows members with assigned-only contact access", async () => {
    mockGetCurrentUserAndTargetWorkspace.mockResolvedValue({
      user: { id: "user-1" },
      targetWorkspace: { id: "ws-1" },
      targetWorkspaceMember: {
        permissions: {
          ...basePermissions,
          onlyAssignedContacts: true,
        },
      },
    })

    await expect(requireContactsAccess("ws-1")).resolves.toEqual({
      canViewEmailAndPhone: false,
      restrictToAssignedUserId: "user-1",
    })

    expect(mockNotFound).not.toHaveBeenCalled()
  })

  test("rejects members without full or assigned-only contact access", async () => {
    mockGetCurrentUserAndTargetWorkspace.mockResolvedValue({
      user: { id: "user-1" },
      targetWorkspace: { id: "ws-1" },
      targetWorkspaceMember: {
        permissions: basePermissions,
      },
    })

    await expect(requireContactsAccess("ws-1")).rejects.toThrow("not found")

    expect(mockNotFound).toHaveBeenCalled()
  })
})

describe("resolveGuardedWorkspaceId", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("returns the workspace id when the requested permission is granted", async () => {
    mockGetCurrentUserAndTargetWorkspace.mockResolvedValue({
      targetWorkspaceMember: {
        permissions: {
          ...basePermissions,
          broadcast: true,
        },
      },
    })

    await expect(
      resolveGuardedWorkspaceId(
        Promise.resolve({ workspaceId: "ws-1" }),
        "broadcast",
      ),
    ).resolves.toBe("ws-1")
  })

  test("rejects when the requested permission is denied", async () => {
    mockGetCurrentUserAndTargetWorkspace.mockResolvedValue({
      targetWorkspaceMember: {
        permissions: basePermissions,
      },
    })

    await expect(
      resolveGuardedWorkspaceId(
        Promise.resolve({ workspaceId: "ws-1" }),
        "broadcast",
      ),
    ).rejects.toThrow("not found")
  })

  test("returns the workspace id for super admins on superAdmin-gated routes", async () => {
    mockGetCurrentUserAndTargetWorkspace.mockResolvedValue({
      targetWorkspaceMember: {
        permissions: {
          ...basePermissions,
          superAdmin: true,
        },
      },
    })

    await expect(
      resolveGuardedWorkspaceId(
        Promise.resolve({ workspaceId: "ws-1" }),
        "superAdmin",
      ),
    ).resolves.toBe("ws-1")
  })

  test("rejects fully-permissioned non-super-admins on superAdmin-gated routes", async () => {
    mockGetCurrentUserAndTargetWorkspace.mockResolvedValue({
      targetWorkspaceMember: {
        permissions: {
          ...basePermissions,
          analytics: true,
          flows: true,
          contacts: true,
          onlyAssignedContacts: true,
          emailAndPhone: true,
          broadcast: true,
          ecommerce: true,
        },
      },
    })

    await expect(
      resolveGuardedWorkspaceId(
        Promise.resolve({ workspaceId: "ws-1" }),
        "superAdmin",
      ),
    ).rejects.toThrow("not found")
  })
})

describe("resolveMemberGuardedWorkspace", () => {
  const params = Promise.resolve({ workspaceId: "ws-1" })
  const target = { id: "ws-1" }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("lets a member without any permission in, as a non-manager", async () => {
    mockGetCurrentUserAndTargetWorkspace.mockResolvedValue({
      targetWorkspace: target,
      targetWorkspaceMember: { permissions: basePermissions },
    })

    await expect(resolveMemberGuardedWorkspace(params)).resolves.toEqual({
      workspaceId: "ws-1",
      canManage: false,
    })
    expect(mockEnforceNotScheduled).toHaveBeenCalledWith(target, false)
  })

  test("reports a super admin as a manager", async () => {
    mockGetCurrentUserAndTargetWorkspace.mockResolvedValue({
      targetWorkspace: target,
      targetWorkspaceMember: {
        permissions: { ...basePermissions, superAdmin: true },
      },
    })

    await expect(resolveMemberGuardedWorkspace(params)).resolves.toEqual({
      workspaceId: "ws-1",
      canManage: true,
    })
    expect(mockEnforceNotScheduled).toHaveBeenCalledWith(target, true)
  })

  test("treats a support session's synthetic membership like its permissions", async () => {
    mockGetCurrentUserAndTargetWorkspace.mockResolvedValue({
      isSupportSession: true,
      targetWorkspace: target,
      targetWorkspaceMember: {
        permissions: { ...basePermissions, superAdmin: true },
      },
    })

    await expect(resolveMemberGuardedWorkspace(params)).resolves.toEqual({
      workspaceId: "ws-1",
      canManage: true,
    })
  })

  test("404s a user who is not a member", async () => {
    mockGetCurrentUserAndTargetWorkspace.mockResolvedValue(null)

    await expect(resolveMemberGuardedWorkspace(params)).rejects.toThrow(
      "not found",
    )
    expect(mockEnforceNotScheduled).not.toHaveBeenCalled()
  })

  test("404s a missing or malformed workspace id before any lookup", async () => {
    await expect(
      resolveMemberGuardedWorkspace(Promise.resolve({ workspaceId: "" })),
    ).rejects.toThrow("not found")
    expect(mockGetCurrentUserAndTargetWorkspace).not.toHaveBeenCalled()
  })
})
