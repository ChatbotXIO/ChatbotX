import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockLoggerInfo,
  mockGetAccessState,
  mockWorkspaceFind,
  mockIsBillingEnabled,
  mockTenantFind,
  mockGetForUser,
} = vi.hoisted(() => ({
  mockTenantFind: vi.fn(),
  mockGetForUser: vi.fn(),
  mockLoggerInfo: vi.fn(),
  mockGetAccessState: vi.fn(),
  mockWorkspaceFind: vi.fn(),
  mockIsBillingEnabled: vi.fn(),
}))

vi.mock("../src/logger", () => ({
  logger: {
    info: mockLoggerInfo,
  },
}))

vi.mock("../src/user/entitlements", () => ({
  isBillingEnabled: mockIsBillingEnabled,
}))

vi.mock("../src/user-quota/service", async () => {
  // The status derivation is pure: use the real one.
  const { userQuotaService } = await vi.importActual<
    typeof import("../src/user-quota/service")
  >("../src/user-quota/service")
  return {
    userQuotaService: {
      getAccessState: mockGetAccessState,
      getForUser: mockGetForUser,
      getAccessStateFromQuota:
        userQuotaService.getAccessStateFromQuota.bind(userQuotaService),
    },
  }
})

vi.mock("../src/enterprise/tenant/service", () => ({
  tenantService: { findById: mockTenantFind },
}))

vi.mock("../src/workspace/service", () => ({
  workspaceService: {
    find: mockWorkspaceFind,
  },
}))

const { withBlockedOwnerGuard } = await import(
  "../src/workspace-lifecycle/with-blocked-owner-guard"
)

const allowedAccessState = {
  blocked: false,
  planName: "Trial",
  status: "trial",
  trialEndsAt: null,
}

const blockedAccessState = {
  ...allowedAccessState,
  blocked: true,
}

const workspace = {
  id: "workspace-1",
  ownerId: "owner-1",
  tenantId: "1",
  scheduledDeletionAt: null,
}

describe("withBlockedOwnerGuard", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockIsBillingEnabled.mockResolvedValue(true)
    mockWorkspaceFind.mockResolvedValue(workspace)
    mockGetAccessState.mockResolvedValue(allowedAccessState)
  })

  test("runs the callback when the workspace is not scheduled for deletion and the owner is not blocked", async () => {
    const fn = vi.fn(async () => "ran")

    await expect(withBlockedOwnerGuard("workspace-1", fn)).resolves.toBe("ran")

    expect(fn).toHaveBeenCalledTimes(1)
    expect(mockLoggerInfo).not.toHaveBeenCalled()
  })

  test("skips a blocked owner on an enterprise deployment with billing", async () => {
    mockIsBillingEnabled.mockResolvedValue(true)
    mockGetAccessState.mockResolvedValue(blockedAccessState)
    const fn = vi.fn(async () => "ran")

    await expect(withBlockedOwnerGuard("workspace-1", fn)).resolves.toBe(
      undefined,
    )

    expect(fn).not.toHaveBeenCalled()
  })

  test("skips the callback when the workspace is scheduled for deletion", async () => {
    mockWorkspaceFind.mockResolvedValue({
      ...workspace,
      scheduledDeletionAt: new Date("2026-01-01T00:00:00Z"),
    })
    const fn = vi.fn(async () => "ran")

    await expect(withBlockedOwnerGuard("workspace-1", fn)).resolves.toBe(
      undefined,
    )

    expect(fn).not.toHaveBeenCalled()
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      {
        freezeReason: "scheduledForDeletion",
        ownerId: "owner-1",
        workspaceId: "workspace-1",
      },
      "Skipping workspace job for frozen workspace",
    )
  })

  test("skips the callback when the owner is blocked", async () => {
    mockGetAccessState.mockResolvedValue(blockedAccessState)
    const fn = vi.fn(async () => "ran")

    await expect(withBlockedOwnerGuard("workspace-1", fn)).resolves.toBe(
      undefined,
    )

    expect(fn).not.toHaveBeenCalled()
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      {
        freezeReason: "ownerBlocked",
        ownerId: "owner-1",
        workspaceId: "workspace-1",
      },
      "Skipping workspace job for frozen workspace",
    )
  })

  test("skips the callback when the workspace row no longer exists", async () => {
    mockWorkspaceFind.mockResolvedValue(undefined)
    const fn = vi.fn(async () => "ran")

    await expect(withBlockedOwnerGuard("workspace-1", fn)).resolves.toBe(
      undefined,
    )

    expect(fn).not.toHaveBeenCalled()
    expect(mockGetAccessState).not.toHaveBeenCalled()
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      {
        freezeReason: "missingWorkspace",
        ownerId: undefined,
        workspaceId: "workspace-1",
      },
      "Skipping workspace job for frozen workspace",
    )
  })

  test("never reads owner quota without billing, where no owner can be entitlement-blocked", async () => {
    mockIsBillingEnabled.mockResolvedValue(false)
    const fn = vi.fn(async () => "ran")

    await expect(withBlockedOwnerGuard("workspace-1", fn)).resolves.toBe("ran")

    expect(fn).toHaveBeenCalledTimes(1)
    expect(mockGetAccessState).not.toHaveBeenCalled()
  })

  test("still skips a workspace scheduled for deletion without billing", async () => {
    mockIsBillingEnabled.mockResolvedValue(false)
    mockWorkspaceFind.mockResolvedValue({
      ...workspace,
      scheduledDeletionAt: new Date("2026-01-01T00:00:00Z"),
    })
    const fn = vi.fn(async () => "ran")

    await expect(withBlockedOwnerGuard("workspace-1", fn)).resolves.toBe(
      undefined,
    )

    expect(fn).not.toHaveBeenCalled()
    expect(mockGetAccessState).not.toHaveBeenCalled()
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      {
        freezeReason: "scheduledForDeletion",
        ownerId: "owner-1",
        workspaceId: "workspace-1",
      },
      "Skipping workspace job for frozen workspace",
    )
  })

  test("skips a workspace scheduled for deletion without consulting quota, so a quota fault cannot break the deletion freeze", async () => {
    mockWorkspaceFind.mockResolvedValue({
      ...workspace,
      scheduledDeletionAt: new Date("2026-01-01T00:00:00Z"),
    })
    mockGetAccessState.mockRejectedValue(new Error("quota read exploded"))
    const fn = vi.fn(async () => "ran")

    await expect(withBlockedOwnerGuard("workspace-1", fn)).resolves.toBe(
      undefined,
    )

    expect(fn).not.toHaveBeenCalled()
    expect(mockGetAccessState).not.toHaveBeenCalled()
  })

  test("keeps fail-open behavior when no workspace id is available", async () => {
    const fn = vi.fn(async () => "ran")

    await expect(withBlockedOwnerGuard(undefined, fn)).resolves.toBe("ran")

    expect(fn).toHaveBeenCalledTimes(1)
    expect(mockWorkspaceFind).not.toHaveBeenCalled()
    expect(mockGetAccessState).not.toHaveBeenCalled()
  })

  describe("sub-account workspaces", () => {
    const subWorkspace = { ...workspace, tenantId: "tenant-1" }
    const tenant = { id: "tenant-1", ownerId: "reseller", status: "active" }
    const resellerQuota = (planStatus: string, periodEnd: Date | null = null) =>
      mockGetForUser.mockResolvedValue({ planStatus, periodEnd })
    const runs = async () => {
      const fn = vi.fn(async () => "ran")
      await withBlockedOwnerGuard("workspace-1", fn)
      return fn.mock.calls.length === 1
    }

    beforeEach(() => {
      mockWorkspaceFind.mockResolvedValue(subWorkspace)
      mockTenantFind.mockResolvedValue(tenant)
      resellerQuota("active")
    })

    test("pauses them while the tenant is suspended, and runs them once active again", async () => {
      mockTenantFind.mockResolvedValue({ ...tenant, status: "suspended" })
      await expect(runs()).resolves.toBe(false)
      expect(mockLoggerInfo).toHaveBeenCalledWith(
        expect.objectContaining({ freezeReason: "ownerBlocked" }),
        "Skipping workspace job for frozen workspace",
      )

      mockTenantFind.mockResolvedValue(tenant)
      await expect(runs()).resolves.toBe(true)
    })

    test("pauses them once the reseller's trial ended", async () => {
      resellerQuota("trial", new Date("2020-01-01T00:00:00Z"))

      await expect(runs()).resolves.toBe(false)
      expect(mockGetForUser).toHaveBeenCalledWith("reseller")
    })

    test("pauses them once the reseller's plan expired", async () => {
      resellerQuota("expired")

      await expect(runs()).resolves.toBe(false)
    })

    test("pauses them in a suspended tenant that has no owner left", async () => {
      mockTenantFind.mockResolvedValue({
        ...tenant,
        ownerId: null,
        status: "suspended",
      })

      await expect(runs()).resolves.toBe(false)
    })

    test("keeps them running during the reseller's trial", async () => {
      resellerQuota("trial", new Date("2999-01-01T00:00:00Z"))

      await expect(runs()).resolves.toBe(true)
    })

    test("keeps them running while the reseller is past_due", async () => {
      resellerQuota("past_due")

      await expect(runs()).resolves.toBe(true)
    })

    test("does not look at the reseller's MAC", async () => {
      mockGetForUser.mockResolvedValue({
        planStatus: "active",
        periodEnd: null,
        macLimit: 1,
        macUsed: 5,
      })

      await expect(runs()).resolves.toBe(true)
    })

    test("leaves the reseller's own workspace to the owner check", async () => {
      mockWorkspaceFind.mockResolvedValue({
        ...subWorkspace,
        ownerId: "reseller",
      })
      mockTenantFind.mockResolvedValue({ ...tenant, status: "suspended" })

      await expect(runs()).resolves.toBe(true)
    })

    test("never reads a tenant for a root workspace", async () => {
      mockWorkspaceFind.mockResolvedValue(workspace)

      await expect(runs()).resolves.toBe(true)
      expect(mockTenantFind).not.toHaveBeenCalled()
    })

    test("does not pause them without billing", async () => {
      mockIsBillingEnabled.mockResolvedValue(false)
      mockTenantFind.mockResolvedValue({ ...tenant, status: "suspended" })

      await expect(runs()).resolves.toBe(true)
      expect(mockTenantFind).not.toHaveBeenCalled()
    })
  })
})
