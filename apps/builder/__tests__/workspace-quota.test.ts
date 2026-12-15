// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const { getForUser, hasReachedLimit, isBillingEnabled } = vi.hoisted(() => ({
  getForUser: vi.fn(),
  hasReachedLimit: vi.fn(),
  isBillingEnabled: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  isBillingEnabled,
  quotaEnforcementService: { hasReachedLimit },
  userQuotaService: { getForUser },
}))

vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class ChatbotXException extends Error {},
}))

const { resolveWorkspaceBlockState } = await import("@/lib/workspace-quota")

beforeEach(() => {
  vi.clearAllMocks()
  getForUser.mockResolvedValue({ planStatus: "expired", periodEnd: null })
  hasReachedLimit.mockResolvedValue(false)
})

describe("resolveWorkspaceBlockState", () => {
  test("blocks an expired owner on a deployment with billing", async () => {
    isBillingEnabled.mockResolvedValue(true)

    const state = await resolveWorkspaceBlockState("owner-1")

    expect(state).toMatchObject({ blocked: true, blockReason: "status" })
    expect(hasReachedLimit).toHaveBeenCalledWith({
      userId: "owner-1",
      metric: "mac",
    })
  })

  test("never reads quota without billing", async () => {
    isBillingEnabled.mockResolvedValue(false)

    const state = await resolveWorkspaceBlockState("owner-1")

    expect(state).toEqual({
      blocked: false,
      blockReason: null,
      quota: null,
      trialEndsAt: null,
    })
    expect(getForUser).not.toHaveBeenCalled()
    expect(hasReachedLimit).not.toHaveBeenCalled()
  })
})
