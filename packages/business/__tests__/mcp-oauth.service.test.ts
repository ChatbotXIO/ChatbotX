import { ChatbotXException } from "@chatbotx.io/business/errors"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { mcpOAuthService } from "../src/mcp-oauth/service"

const mocks = vi.hoisted(() => ({
  deleteAccessTokens: vi.fn(),
  deleteConsents: vi.fn(),
  deleteExpiredAccessTokens: vi.fn(),
  deleteExpiredRefreshTokens: vi.fn(),
  deleteExpiredMobileRefreshTokens: vi.fn(),
  deleteRefreshTokens: vi.fn(),
  dispatchAuditRecordSafely: vi.fn(),
  updateWorkspace: vi.fn(),
  findClientById: vi.fn(),
  findMembership: vi.fn(),
  findUserById: vi.fn(),
  findLatestConsent: vi.fn(),
  invalidateCacheByTags: vi.fn(),
  listGivenConsents: vi.fn(),
  listMemberships: vi.fn(),
  logInfo: vi.fn(),
  resolveWorkspaceAccess: vi.fn(),
  setConsentWorkspace: vi.fn(),
  transaction: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  oauthAccessTokenRepository: {
    deleteByUserAndClient: mocks.deleteAccessTokens,
    deleteExpired: mocks.deleteExpiredAccessTokens,
  },
  oauthClientRepository: { findByClientId: mocks.findClientById },
  oauthConsentRepository: {
    deleteByUserAndClient: mocks.deleteConsents,
    findLatestGivenByUserAndClient: mocks.findLatestConsent,
    listGivenByUser: mocks.listGivenConsents,
    setWorkspaceByUserAndClient: mocks.setConsentWorkspace,
  },
  oauthRefreshTokenRepository: {
    deleteByUserAndClient: mocks.deleteRefreshTokens,
    deleteExpired: mocks.deleteExpiredRefreshTokens,
  },
  mobileRefreshTokenRepository: {
    deleteExpired: mocks.deleteExpiredMobileRefreshTokens,
  },
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: mocks.transaction },
}))
vi.mock("../src/audit/dispatcher", () => ({
  dispatchAuditRecordSafely: mocks.dispatchAuditRecordSafely,
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { update: mocks.updateWorkspace },
}))
vi.mock("../src/logger", () => ({ logger: { info: mocks.logInfo } }))
vi.mock("../src/user/service", () => ({
  userService: { findByIdOrFail: mocks.findUserById },
}))
vi.mock("../src/workspace-member/service", () => ({
  workspaceMemberService: {
    findMembership: mocks.findMembership,
    listByUserId: mocks.listMemberships,
  },
}))
vi.mock("../src/workspace-support-access/resolve-access", () => ({
  resolveWorkspaceAccess: mocks.resolveWorkspaceAccess,
}))
vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: mocks.invalidateCacheByTags,
}))

const user = { id: "user-1", email: "owner@example.com" }
const TENANT_ID = "tenant-root"
const workspace = {
  id: "workspace-1",
  name: "Workspace",
  ownerId: user.id,
  tenantId: TENANT_ID,
}
const activeClient = { clientId: "client-1", disabled: false }

const makeAdminAccess = () => {
  const member = {
    permissions: {},
    role: "owner",
    workspace,
    workspaceId: workspace.id,
  }
  mocks.findMembership.mockResolvedValue(member)
  mocks.resolveWorkspaceAccess.mockResolvedValue({
    isSupportSession: false,
    member,
    workspace,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findClientById.mockResolvedValue(activeClient)
  mocks.findLatestConsent.mockResolvedValue({ workspaceId: workspace.id })
  mocks.findUserById.mockResolvedValue(user)
  mocks.listMemberships.mockResolvedValue([])
  mocks.transaction.mockImplementation(async (callback) => await callback({}))
  makeAdminAccess()
})

describe("mcpOAuthService.resolvePrincipal", () => {
  test("accepts a valid Better Auth OAuth principal", async () => {
    await expect(
      mcpOAuthService.resolvePrincipal({
        clientId: "client-1",
        userId: user.id,
        tenantId: TENANT_ID,
      }),
    ).resolves.toEqual({
      kind: "principal",
      principal: { clientId: "client-1", user, workspace },
    })

    expect(mocks.findClientById).toHaveBeenCalledWith("client-1")
    expect(mocks.findLatestConsent).toHaveBeenCalledWith({
      clientId: "client-1",
      userId: user.id,
    })
  })

  test("rejects a disabled or missing OAuth client", async () => {
    mocks.findClientById.mockResolvedValueOnce({
      ...activeClient,
      disabled: true,
    })

    await expect(
      mcpOAuthService.resolvePrincipal({
        clientId: "client-1",
        userId: user.id,
        tenantId: TENANT_ID,
      }),
    ).resolves.toEqual({ kind: "invalidToken" })
    expect(mocks.findUserById).not.toHaveBeenCalled()
  })

  test("rejects a deleted token subject", async () => {
    mocks.findUserById.mockRejectedValueOnce(
      new ChatbotXException("Not found", "notFound", 404),
    )

    await expect(
      mcpOAuthService.resolvePrincipal({
        clientId: "client-1",
        userId: user.id,
        tenantId: TENANT_ID,
      }),
    ).resolves.toEqual({ kind: "invalidToken" })
  })

  test("rejects a principal with no consent", async () => {
    mocks.findLatestConsent.mockResolvedValueOnce(null)

    await expect(
      mcpOAuthService.resolvePrincipal({
        clientId: "client-1",
        userId: user.id,
        tenantId: TENANT_ID,
      }),
    ).resolves.toEqual({ kind: "invalidToken" })
  })

  test("rejects a requested workspace different from the consented workspace", async () => {
    await expect(
      mcpOAuthService.resolvePrincipal({
        clientId: "client-1",
        userId: user.id,
        workspaceId: "other-workspace",
        tenantId: TENANT_ID,
      }),
    ).resolves.toEqual({ kind: "forbidden" })
    expect(mocks.findMembership).not.toHaveBeenCalled()
  })

  test("forbids a consented workspace the user no longer administers", async () => {
    const member = { permissions: {}, role: "agent", workspace }
    mocks.findMembership.mockResolvedValueOnce(member)
    mocks.resolveWorkspaceAccess.mockResolvedValueOnce({
      isSupportSession: false,
      member,
      workspace,
    })

    await expect(
      mcpOAuthService.resolvePrincipal({
        clientId: "client-1",
        userId: user.id,
        tenantId: TENANT_ID,
      }),
    ).resolves.toEqual({ kind: "forbidden" })
  })

  test("forbids a synthetic platform-support membership", async () => {
    mocks.findMembership.mockResolvedValueOnce(null)
    mocks.resolveWorkspaceAccess.mockResolvedValueOnce({
      isSupportSession: true,
      member: { permissions: {}, role: "owner", workspace },
      workspace,
    })

    await expect(
      mcpOAuthService.resolvePrincipal({
        clientId: "client-1",
        userId: user.id,
        tenantId: TENANT_ID,
      }),
    ).resolves.toEqual({ kind: "forbidden" })
  })

  test("forbids a workspace the user cannot access at all", async () => {
    mocks.findMembership.mockResolvedValueOnce(null)
    mocks.resolveWorkspaceAccess.mockResolvedValueOnce(null)

    await expect(
      mcpOAuthService.resolvePrincipal({
        clientId: "client-1",
        userId: user.id,
        tenantId: TENANT_ID,
      }),
    ).resolves.toEqual({ kind: "forbidden" })
  })

  test("accepts the consented workspace when it is requested explicitly", async () => {
    await expect(
      mcpOAuthService.resolvePrincipal({
        clientId: "client-1",
        userId: user.id,
        workspaceId: workspace.id,
        tenantId: TENANT_ID,
      }),
    ).resolves.toMatchObject({ kind: "principal" })
  })

  test("auto-selects the only authorizable workspace for legacy unbound consent", async () => {
    mocks.findLatestConsent.mockResolvedValueOnce({ workspaceId: null })
    mocks.listMemberships.mockResolvedValueOnce([
      { permissions: {}, role: "owner", workspace },
    ])

    await expect(
      mcpOAuthService.resolvePrincipal({
        clientId: "client-1",
        userId: user.id,
        tenantId: TENANT_ID,
      }),
    ).resolves.toEqual({
      kind: "principal",
      principal: { clientId: "client-1", user, workspace },
    })
    expect(mocks.findMembership).toHaveBeenCalledWith({
      userId: user.id,
      workspaceId: workspace.id,
    })
  })

  test("forbids legacy unbound consent when no workspace is authorizable", async () => {
    mocks.findLatestConsent.mockResolvedValueOnce({ workspaceId: null })
    mocks.listMemberships.mockResolvedValueOnce([
      { permissions: {}, role: "agent", workspace },
      {
        permissions: {},
        role: "owner",
        workspace: {
          id: "workspace-2",
          name: "Deleting",
          scheduledDeletionAt: new Date("2026-10-01T00:00:00.000Z"),
        },
      },
    ])

    await expect(
      mcpOAuthService.resolvePrincipal({
        clientId: "client-1",
        userId: user.id,
        tenantId: TENANT_ID,
      }),
    ).resolves.toEqual({ kind: "forbidden" })
  })

  test("requires a workspace selection for legacy unbound consent", async () => {
    mocks.findLatestConsent.mockResolvedValueOnce({ workspaceId: null })
    mocks.listMemberships.mockResolvedValueOnce([
      {
        permissions: {},
        role: "owner",
        workspace: {
          id: "workspace-1",
          name: "Workspace",
          tenantId: TENANT_ID,
        },
      },
      {
        permissions: { superAdmin: true },
        role: "agent",
        workspace: {
          id: "workspace-2",
          name: "Second workspace",
          tenantId: TENANT_ID,
        },
      },
    ])

    await expect(
      mcpOAuthService.resolvePrincipal({
        clientId: "client-1",
        userId: user.id,
        tenantId: TENANT_ID,
      }),
    ).resolves.toEqual({
      kind: "workspaceSelectionRequired",
      workspaces: [
        { id: "workspace-1", name: "Workspace" },
        { id: "workspace-2", name: "Second workspace" },
      ],
    })
  })
})

describe("mcpOAuthService tenant scoping", () => {
  test("reports tenantMismatch for a token whose tenant differs from the workspace's tenant, without revoking", async () => {
    await expect(
      mcpOAuthService.resolvePrincipal({
        clientId: "client-1",
        userId: user.id,
        tenantId: "tenant-other",
      }),
    ).resolves.toEqual({ kind: "tenantMismatch" })
    expect(mocks.transaction).not.toHaveBeenCalled()
  })

  test("auto-selects the only workspace inside the token's tenant", async () => {
    mocks.findLatestConsent.mockResolvedValueOnce({ workspaceId: null })
    const other = { ...workspace, id: "workspace-2", tenantId: "tenant-other" }
    const asMember = (item: typeof workspace) => ({
      permissions: {},
      role: "owner",
      workspace: item,
      workspaceId: item.id,
    })
    mocks.listMemberships.mockResolvedValue([
      asMember(workspace),
      asMember(other),
    ])

    await expect(
      mcpOAuthService.resolvePrincipal({
        clientId: "client-1",
        userId: user.id,
        tenantId: TENANT_ID,
      }),
    ).resolves.toMatchObject({ kind: "principal" })
  })

  test("lists only the host tenant's workspaces on the consent screen", async () => {
    const other = { ...workspace, id: "workspace-2", tenantId: "tenant-other" }
    mocks.listMemberships.mockResolvedValue(
      [workspace, other].map((item) => ({
        permissions: {},
        role: "owner",
        workspace: item,
        workspaceId: item.id,
      })),
    )

    await expect(
      mcpOAuthService.listAuthorizableWorkspaces({
        userId: user.id,
        tenantId: "tenant-other",
      }),
    ).resolves.toEqual([{ id: "workspace-2", name: "Workspace" }])
  })

  test("refuses to bind a workspace of another tenant", async () => {
    await expect(
      mcpOAuthService.bindConsentWorkspace({
        clientId: "client-1",
        user,
        workspaceId: workspace.id,
        hostTenantId: "tenant-other",
      }),
    ).rejects.toMatchObject({ code: "forbidden" })
    expect(mocks.setConsentWorkspace).not.toHaveBeenCalled()
  })
})

describe("mcpOAuthService.bindConsentWorkspace", () => {
  test("updates the consent only after confirming current admin access", async () => {
    mocks.setConsentWorkspace.mockResolvedValueOnce(1)

    await expect(
      mcpOAuthService.bindConsentWorkspace({
        clientId: "client-1",
        user,
        workspaceId: workspace.id,
        hostTenantId: TENANT_ID,
      }),
    ).resolves.toBeUndefined()

    expect(mocks.setConsentWorkspace).toHaveBeenCalledWith({
      clientId: "client-1",
      userId: user.id,
      workspaceId: workspace.id,
    })
  })

  test("rejects a workspace the user does not administer without writing", async () => {
    const member = { permissions: {}, role: "agent", workspace }
    mocks.findMembership.mockResolvedValueOnce(member)
    mocks.resolveWorkspaceAccess.mockResolvedValueOnce({
      isSupportSession: false,
      member,
      workspace,
    })

    await expect(
      mcpOAuthService.bindConsentWorkspace({
        clientId: "client-1",
        user,
        workspaceId: workspace.id,
        hostTenantId: TENANT_ID,
      }),
    ).rejects.toMatchObject({ code: "forbidden" })
    expect(mocks.setConsentWorkspace).not.toHaveBeenCalled()
  })

  test("rejects a workspace scheduled for deletion without writing", async () => {
    const deleting = {
      ...workspace,
      scheduledDeletionAt: new Date("2026-10-01T00:00:00.000Z"),
    }
    const member = { permissions: {}, role: "owner", workspace: deleting }
    mocks.findMembership.mockResolvedValueOnce(member)
    mocks.resolveWorkspaceAccess.mockResolvedValueOnce({
      isSupportSession: false,
      member,
      workspace: deleting,
    })

    await expect(
      mcpOAuthService.bindConsentWorkspace({
        clientId: "client-1",
        user,
        workspaceId: workspace.id,
        hostTenantId: TENANT_ID,
      }),
    ).rejects.toMatchObject({ code: "forbidden" })
    expect(mocks.setConsentWorkspace).not.toHaveBeenCalled()
  })

  test("fails when Better Auth did not create a consent", async () => {
    mocks.setConsentWorkspace.mockResolvedValueOnce(0)

    await expect(
      mcpOAuthService.bindConsentWorkspace({
        clientId: "client-1",
        user,
        workspaceId: workspace.id,
        hostTenantId: TENANT_ID,
      }),
    ).rejects.toMatchObject({ code: "notFound" })
  })
})

describe("mcpOAuthService grants", () => {
  test("retains all Better Auth scopes and falls back to the client id", async () => {
    const authorizedAt = new Date("2026-10-01T00:00:00.000Z")
    mocks.listGivenConsents.mockResolvedValueOnce([
      {
        activeUntil: null,
        clientIcon: null,
        clientId: "client-1",
        clientName: null,
        firstAuthorizedAt: authorizedAt,
        lastRefreshedAt: null,
        scopes: ["openid", "profile", "openid"],
      },
    ])

    await expect(
      mcpOAuthService.listGrantsForUser({
        tenantId: TENANT_ID,
        userId: user.id,
      }),
    ).resolves.toEqual([
      {
        activeUntil: null,
        clientIcon: null,
        clientId: "client-1",
        clientName: "client-1",
        firstAuthorizedAt: authorizedAt,
        lastRefreshedAt: null,
        scopes: ["openid", "profile"],
      },
    ])
  })

  test("revokes access tokens, refresh tokens, and consents together", async () => {
    mocks.deleteAccessTokens.mockResolvedValueOnce(1)
    mocks.deleteConsents.mockResolvedValueOnce(1)
    mocks.deleteRefreshTokens.mockResolvedValueOnce(1)

    await expect(
      mcpOAuthService.revokeGrant({ clientId: "client-1", userId: user.id }),
    ).resolves.toBe(true)
    expect(mocks.deleteAccessTokens).toHaveBeenCalledWith(
      { clientId: "client-1", userId: user.id },
      {},
    )
    expect(mocks.deleteRefreshTokens).toHaveBeenCalledWith(
      { clientId: "client-1", userId: user.id },
      {},
    )
  })

  test("returns false and does not log when there is nothing to revoke", async () => {
    mocks.deleteAccessTokens.mockResolvedValueOnce(0)
    mocks.deleteConsents.mockResolvedValueOnce(0)
    mocks.deleteRefreshTokens.mockResolvedValueOnce(0)

    await expect(
      mcpOAuthService.revokeGrant({ clientId: "client-1", userId: user.id }),
    ).resolves.toBe(false)
    expect(mocks.logInfo).not.toHaveBeenCalled()
  })

  test("propagates a revoke failure without logging success", async () => {
    mocks.deleteConsents.mockRejectedValueOnce(new Error("db down"))

    await expect(
      mcpOAuthService.revokeGrant({ clientId: "client-1", userId: user.id }),
    ).rejects.toThrow("db down")
    expect(mocks.logInfo).not.toHaveBeenCalled()
  })

  test("purges expired access, OAuth refresh, and mobile refresh tokens", async () => {
    const now = new Date("2026-10-01T00:00:00.000Z")
    mocks.deleteExpiredAccessTokens.mockResolvedValueOnce(2)
    mocks.deleteExpiredRefreshTokens.mockResolvedValueOnce(3)
    mocks.deleteExpiredMobileRefreshTokens.mockResolvedValueOnce(4)

    await expect(mcpOAuthService.purgeExpiredTokens(now)).resolves.toBe(9)
  })
})

describe("mcpOAuthService.setConnectorDeletesAllowed", () => {
  const set = (allowed: boolean) =>
    mcpOAuthService.setConnectorDeletesAllowed({
      user,
      workspaceId: workspace.id,
      allowed,
    })

  test.each([
    [true, "allowed deletes from Claude connections"],
    [false, "blocked deletes from Claude connections"],
  ])("an admin sets it to %s and it is audited", async (allowed, detail) => {
    await set(allowed)

    expect(mocks.findMembership).toHaveBeenCalledWith({
      userId: user.id,
      workspaceId: workspace.id,
    })
    // `tx` is what makes `update` skip its own generic audit entry.
    expect(mocks.updateWorkspace).toHaveBeenCalledWith({
      id: workspace.id,
      data: { mcpConnectorDeletesAllowed: allowed },
      tx: { transaction: mocks.transaction },
    })
    expect(mocks.dispatchAuditRecordSafely).toHaveBeenCalledWith(
      { userId: user.id, workspaceId: workspace.id, action: "update", detail },
      expect.any(String),
    )
  })

  test.each([
    ["a member", { isSupportSession: false, member: { role: "member" } }],
    [
      "a support session",
      { isSupportSession: true, member: { role: "owner" } },
    ],
    ["a non-member", null],
  ])("%s cannot set it", async (_label, access) => {
    mocks.resolveWorkspaceAccess.mockResolvedValue(
      access && {
        ...access,
        member: { ...access.member, permissions: {} },
        workspace,
      },
    )

    await expect(set(true)).rejects.toMatchObject({ code: "forbidden" })
    expect(mocks.updateWorkspace).not.toHaveBeenCalled()
    expect(mocks.dispatchAuditRecordSafely).not.toHaveBeenCalled()
  })
})
