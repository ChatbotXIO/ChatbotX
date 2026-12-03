// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockGetCurrentUserAndTargetWorkspace } = vi.hoisted(() => ({
  mockGetCurrentUserAndTargetWorkspace: vi.fn(),
}))

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => `t:${key}`,
}))
vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: mockGetCurrentUserAndTargetWorkspace,
}))

const { assertSuperAdminPermission, assertWorkspaceSuperAdmin } = await import(
  "../assert-workspace-super-admin"
)

const SUPER_ADMIN_ERROR = "t:errors.superAdminRequired"

beforeEach(() => {
  vi.clearAllMocks()
})

describe("assertSuperAdminPermission", () => {
  test("throws the translated error for a member without superAdmin", async () => {
    await expect(assertSuperAdminPermission({ flows: true })).rejects.toThrow(
      SUPER_ADMIN_ERROR,
    )
  })

  test("throws when the permissions object is empty", async () => {
    await expect(assertSuperAdminPermission({})).rejects.toThrow(
      SUPER_ADMIN_ERROR,
    )
  })

  test("throws when superAdmin is not strictly true", async () => {
    await expect(
      assertSuperAdminPermission({ superAdmin: false }),
    ).rejects.toThrow(SUPER_ADMIN_ERROR)
  })

  test("passes for a superAdmin without querying the database", async () => {
    await expect(
      assertSuperAdminPermission({ superAdmin: true }),
    ).resolves.toBeUndefined()
    expect(mockGetCurrentUserAndTargetWorkspace).not.toHaveBeenCalled()
  })
})

describe("assertWorkspaceSuperAdmin", () => {
  test("throws when the caller is not a member", async () => {
    mockGetCurrentUserAndTargetWorkspace.mockResolvedValue(undefined)

    await expect(assertWorkspaceSuperAdmin("ws-1")).rejects.toThrow(
      SUPER_ADMIN_ERROR,
    )
  })

  test("throws for a member without superAdmin", async () => {
    mockGetCurrentUserAndTargetWorkspace.mockResolvedValue({
      targetWorkspaceMember: { permissions: {} },
    })

    await expect(assertWorkspaceSuperAdmin("ws-1")).rejects.toThrow(
      SUPER_ADMIN_ERROR,
    )
  })

  test("passes for a superAdmin member", async () => {
    mockGetCurrentUserAndTargetWorkspace.mockResolvedValue({
      targetWorkspaceMember: { permissions: { superAdmin: true } },
    })

    await expect(assertWorkspaceSuperAdmin("ws-1")).resolves.toBeUndefined()
    expect(mockGetCurrentUserAndTargetWorkspace).toHaveBeenCalledWith("ws-1")
  })
})
