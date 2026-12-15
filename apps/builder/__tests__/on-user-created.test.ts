// @vitest-environment node

import type { AuthCreatedUser } from "@chatbotx.io/auth/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  ensureBootstrapPlan,
  isBillingEnabled,
  loggerWarn,
  provisionBootstrapAdmin,
  quotaQueueAdd,
} = vi.hoisted(() => ({
  ensureBootstrapPlan: vi.fn(async () => undefined),
  isBillingEnabled: vi.fn(async () => true),
  loggerWarn: vi.fn(),
  provisionBootstrapAdmin: vi.fn(async () => false),
  quotaQueueAdd: vi.fn(async () => undefined),
}))

vi.mock("@chatbotx.io/business", () => ({
  isBillingEnabled,
  platformAdminService: { provisionBootstrapAdmin },
  userQuotaService: { ensureBootstrapPlan },
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  QuotaJobAction: { publishEntitlements: "publishEntitlements" },
  quotaQueue: { add: quotaQueueAdd },
}))

vi.mock("@/lib/log", () => ({ logger: { warn: loggerWarn } }))

const { onUserCreated } = await import("@/lib/auth/on-user-created")

const user = (overrides: Partial<AuthCreatedUser> = {}) =>
  ({
    email: "user@example.com",
    id: "user-1",
    isAnonymous: false,
    ...overrides,
  }) as AuthCreatedUser

beforeEach(() => {
  vi.clearAllMocks()
  isBillingEnabled.mockResolvedValue(true)
  ensureBootstrapPlan.mockResolvedValue(undefined)
  provisionBootstrapAdmin.mockResolvedValue(false)
  quotaQueueAdd.mockResolvedValue(undefined)
})

describe("onUserCreated platform admin bootstrap", () => {
  test("provisions the matching root user even without billing", async () => {
    isBillingEnabled.mockResolvedValue(false)
    const createdUser = user({
      email: "admin@example.com",
      tenantId: "1",
    })

    await onUserCreated(createdUser)

    expect(provisionBootstrapAdmin).toHaveBeenCalledWith(createdUser)
    expect(ensureBootstrapPlan).not.toHaveBeenCalled()
    expect(quotaQueueAdd).not.toHaveBeenCalled()
  })

  test("skips platform administration provisioning for anonymous users", async () => {
    await onUserCreated(user({ isAnonymous: true }))

    expect(provisionBootstrapAdmin).not.toHaveBeenCalled()
  })
})

describe("onUserCreated quota bootstrap", () => {
  test("stamps the bootstrap plan before enqueueing entitlements with billing", async () => {
    const calls: string[] = []
    ensureBootstrapPlan.mockImplementation(() => {
      calls.push("bootstrap")
      return Promise.resolve(undefined)
    })
    quotaQueueAdd.mockImplementation(() => {
      calls.push("enqueue")
      return Promise.resolve(undefined)
    })

    await onUserCreated(user())

    expect(ensureBootstrapPlan).toHaveBeenCalledWith({
      userId: "user-1",
      tenantId: undefined,
    })
    expect(quotaQueueAdd).toHaveBeenCalledWith("publishEntitlements", {
      type: "publishEntitlements",
      data: { userId: "user-1" },
    })
    expect(calls).toEqual(["bootstrap", "enqueue"])
  })

  test("skips bootstrap and enqueue without billing", async () => {
    isBillingEnabled.mockResolvedValue(false)

    await onUserCreated(user())

    expect(ensureBootstrapPlan).not.toHaveBeenCalled()
    expect(quotaQueueAdd).not.toHaveBeenCalled()
  })

  test("skips bootstrap and enqueue for anonymous users", async () => {
    await onUserCreated(user({ isAnonymous: true }))
    expect(ensureBootstrapPlan).not.toHaveBeenCalled()
    expect(quotaQueueAdd).not.toHaveBeenCalled()
  })

  test("continues enqueueing when bootstrap stamping fails", async () => {
    const err = new Error("db down")
    ensureBootstrapPlan.mockRejectedValue(err)

    await expect(onUserCreated(user())).resolves.toBeUndefined()

    expect(quotaQueueAdd).toHaveBeenCalledWith("publishEntitlements", {
      type: "publishEntitlements",
      data: { userId: "user-1" },
    })
    expect(loggerWarn).toHaveBeenCalledWith(
      { err, userId: "user-1" },
      "Failed to stamp bootstrap quota on sign-up",
    )
  })

  test("passes tenant id to the bootstrap stamp", async () => {
    await onUserCreated(user({ tenantId: "tenant-42" }))

    expect(ensureBootstrapPlan).toHaveBeenCalledWith({
      userId: "user-1",
      tenantId: "tenant-42",
    })
  })
})
