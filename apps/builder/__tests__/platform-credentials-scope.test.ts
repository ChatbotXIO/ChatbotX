// @vitest-environment node
import type { UserModel } from "@chatbotx.io/database/types"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { resolveCredentialScopedUserId } from "../src/features/platform-credentials/scope"

const { canUseOwnCredentialsSpy, isCloudSpy, isSuperAdminSpy } = vi.hoisted(
  () => ({
    canUseOwnCredentialsSpy: vi.fn(),
    isCloudSpy: vi.fn(),
    isSuperAdminSpy: vi.fn(),
  }),
)

vi.mock("@chatbotx.io/business", () => ({
  canUseOwnCredentials: canUseOwnCredentialsSpy,
  isSuperAdmin: isSuperAdminSpy,
}))
vi.mock("@/env", () => ({ isCloud: isCloudSpy }))

const asUser = (id: string) => ({ id }) as UserModel

describe("resolveCredentialScopedUserId", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    isCloudSpy.mockReturnValue(true)
  })

  test("rejects a non-super-admin requesting platform scope", async () => {
    isSuperAdminSpy.mockResolvedValue(false)

    await expect(
      resolveCredentialScopedUserId(asUser("user-1"), "platform"),
    ).rejects.toThrow("Unauthorized")
  })

  test("resolves platform scope to undefined for a super admin", async () => {
    isSuperAdminSpy.mockResolvedValue(true)

    await expect(
      resolveCredentialScopedUserId(asUser("admin-1"), "platform"),
    ).resolves.toBeUndefined()
  })

  test("rejects user scope for a cloud user without credential entitlement", async () => {
    isSuperAdminSpy.mockResolvedValue(false)
    canUseOwnCredentialsSpy.mockResolvedValue(false)
    await expect(
      resolveCredentialScopedUserId(asUser("user-1"), "user"),
    ).rejects.toThrow("Unauthorized")
    expect(isSuperAdminSpy).not.toHaveBeenCalled()
  })

  test("resolves user scope for a cloud user with credential entitlement", async () => {
    canUseOwnCredentialsSpy.mockResolvedValue(true)

    await expect(
      resolveCredentialScopedUserId(asUser("user-1"), "user"),
    ).resolves.toBe("user-1")
  })

  test("resolves a user scope for credential cleanup after an entitlement downgrade", async () => {
    canUseOwnCredentialsSpy.mockResolvedValue(false)

    await expect(
      resolveCredentialScopedUserId(asUser("user-1"), "user", {
        allowWithoutEntitlement: true,
      }),
    ).resolves.toBe("user-1")
    expect(canUseOwnCredentialsSpy).not.toHaveBeenCalled()
  })

  describe("self-hosted, where user scope is the platform-wide credentials", () => {
    beforeEach(() => {
      isCloudSpy.mockReturnValue(false)
    })

    test.each([
      undefined,
      { allowWithoutEntitlement: true },
    ])("rejects a non-super-admin (options: %o)", async (options) => {
      isSuperAdminSpy.mockResolvedValue(false)

      await expect(
        resolveCredentialScopedUserId(asUser("user-1"), "user", options),
      ).rejects.toThrow("Unauthorized")
    })

    test("resolves to undefined for a super admin", async () => {
      isSuperAdminSpy.mockResolvedValue(true)

      await expect(
        resolveCredentialScopedUserId(asUser("admin-1"), "user"),
      ).resolves.toBeUndefined()
    })
  })
})
