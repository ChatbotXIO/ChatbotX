// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockForbidden, mockGetCurrentUserAndTargetWorkspace, mockNotFound } =
  vi.hoisted(() => ({
    mockForbidden: vi.fn(() => {
      throw new Error("forbidden")
    }),
    mockGetCurrentUserAndTargetWorkspace: vi.fn(),
    mockNotFound: vi.fn(() => {
      throw new Error("not found")
    }),
  }))

vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: mockGetCurrentUserAndTargetWorkspace,
}))

vi.mock("next/navigation", () => ({
  forbidden: mockForbidden,
  notFound: mockNotFound,
}))

const mockEnforceNotScheduled = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock("@/lib/workspace/require-not-scheduled-for-deletion", () => ({
  enforceWorkspaceNotScheduledForDeletionFromRequest: mockEnforceNotScheduled,
}))

const permissionSpies = vi.hoisted(() => ({
  hasConversionsReadAccess: vi.fn(),
  hasWorkspacePermission: vi.fn(),
}))

// Wrap the real predicates so a test can assert the page guards delegate to
// them rather than re-deriving the rule.
vi.mock("@chatbotx.io/business/workspace-member/permissions", async () => {
  const actual = await vi.importActual<
    typeof import("@chatbotx.io/business/workspace-member/permissions")
  >("@chatbotx.io/business/workspace-member/permissions")
  permissionSpies.hasConversionsReadAccess.mockImplementation(
    actual.hasConversionsReadAccess,
  )
  permissionSpies.hasWorkspacePermission.mockImplementation(
    actual.hasWorkspacePermission,
  )
  return {
    ...actual,
    hasConversionsReadAccess: permissionSpies.hasConversionsReadAccess,
    hasWorkspacePermission: permissionSpies.hasWorkspacePermission,
  }
})

const {
  requireContactsAccess,
  requireConversionsReadAccess,
  requireWorkspaceMembership,
  requireWorkspacePermission,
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
  triggers: false,
  webhooks: false,
  conversions: false,
}

// `ads` is left out of the base: a stored row without it reads as `analytics`.
function mockMemberWith(
  permissions: Partial<typeof basePermissions & { ads: boolean }>,
) {
  mockGetCurrentUserAndTargetWorkspace.mockResolvedValue({
    user: { id: "user-1" },
    targetWorkspace: { id: "ws-1" },
    targetWorkspaceMember: {
      permissions: { ...basePermissions, ...permissions },
    },
  })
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
          triggers: true,
          webhooks: true,
          conversions: true,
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

describe("requireWorkspacePermission for a section key", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("a non-super-admin holding `triggers` opens it", async () => {
    mockMemberWith({ triggers: true })

    await expect(
      requireWorkspacePermission("ws-1", "triggers"),
    ).resolves.toBeTruthy()
    expect(permissionSpies.hasWorkspacePermission).toHaveBeenCalledWith(
      expect.objectContaining({ triggers: true }),
      "triggers",
    )
  })

  test("a member without it gets a 404", async () => {
    mockMemberWith({ webhooks: true })

    await expect(
      requireWorkspacePermission("ws-1", "triggers"),
    ).rejects.toThrow("not found")
  })
})

describe("requireConversionsReadAccess", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("opens for a member holding conversions, through the shared predicate", async () => {
    mockMemberWith({ conversions: true })

    await expect(requireConversionsReadAccess("ws-1")).resolves.toBeTruthy()
    expect(permissionSpies.hasConversionsReadAccess).toHaveBeenCalledWith(
      expect.objectContaining({ conversions: true }),
    )
  })

  test("404s a member with neither analytics nor conversions", async () => {
    mockMemberWith({ triggers: true, webhooks: true, contacts: true })

    await expect(requireConversionsReadAccess("ws-1")).rejects.toThrow(
      "not found",
    )
  })
})

describe("resolveGuardedWorkspaceId with denied: forbidden (Settings)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })
  const params = Promise.resolve({ workspaceId: "11640681410281472" })

  test("a member without the permission gets a 403, not a 404", async () => {
    mockGetCurrentUserAndTargetWorkspace.mockResolvedValue({
      user: { id: "user-1" },
      targetWorkspace: { id: "11640681410281472" },
      targetWorkspaceMember: {
        permissions: { ...basePermissions, broadcast: true },
      },
    })

    await expect(
      resolveGuardedWorkspaceId(params, "superAdmin", { denied: "forbidden" }),
    ).rejects.toThrow("forbidden")
    expect(mockNotFound).not.toHaveBeenCalled()
  })

  test("a non-member still gets a 404: the workspace is not revealed", async () => {
    mockGetCurrentUserAndTargetWorkspace.mockResolvedValue(null)

    await expect(
      resolveGuardedWorkspaceId(params, "superAdmin", { denied: "forbidden" }),
    ).rejects.toThrow("not found")
    expect(mockForbidden).not.toHaveBeenCalled()
  })

  test("without the option a member without the permission still gets a 404", async () => {
    mockGetCurrentUserAndTargetWorkspace.mockResolvedValue({
      user: { id: "user-1" },
      targetWorkspace: { id: "11640681410281472" },
      targetWorkspaceMember: { permissions: basePermissions },
    })

    await expect(
      resolveGuardedWorkspaceId(params, "superAdmin"),
    ).rejects.toThrow("not found")
    expect(mockForbidden).not.toHaveBeenCalled()
  })
})

describe("requireWorkspaceMembership", () => {
  test("opens for a member with no permissions at all", async () => {
    mockMemberWith({})

    await expect(requireWorkspaceMembership("ws-1")).resolves.toBeTruthy()
  })
})
