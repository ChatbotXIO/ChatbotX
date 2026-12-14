import { beforeEach, describe, expect, test, vi } from "vitest"

const { findById, tryConsume, release, isCloud, storeGet } = vi.hoisted(() => ({
  findById: vi.fn(),
  tryConsume: vi.fn(),
  release: vi.fn(),
  isCloud: vi.fn(),
  storeGet: vi.fn(),
}))

vi.mock("@chatbotx.io/database/schema", () => ({ ROOT_TENANT_ID: "1" }))
vi.mock("../src/keys", () => ({ isCloud }))
vi.mock("../src/enterprise/tenant/service", () => ({
  tenantService: { findById },
}))
vi.mock("../src/quota-enforcement/service", () => ({
  quotaEnforcementService: { tryConsume, release },
}))
vi.mock("../src/user-quota/service", () => ({
  userQuotaService: {
    hasTenantDefaultPlan: (tenantId: string) =>
      storeGet(tenantId).then((v: unknown) => v !== null),
  },
}))

const {
  isTenantSignupPlanReady,
  releaseSubAccountSlot,
  reserveSubAccountSlot,
} = await import("../src/user-quota/sub-accounts")

beforeEach(() => {
  vi.clearAllMocks()
  isCloud.mockReturnValue(true)
  findById.mockResolvedValue({ id: "42", ownerId: "owner-1" })
  tryConsume.mockResolvedValue({ ok: true })
  release.mockResolvedValue(undefined)
})

describe("reserveSubAccountSlot", () => {
  test("root tenant is ok without touching the pool", async () => {
    await expect(reserveSubAccountSlot("1")).resolves.toEqual({ ok: true })
    expect(tryConsume).not.toHaveBeenCalled()
  })

  test("off-cloud is ok without touching the pool", async () => {
    isCloud.mockReturnValue(false)
    await expect(reserveSubAccountSlot("42")).resolves.toEqual({ ok: true })
    expect(findById).not.toHaveBeenCalled()
    expect(tryConsume).not.toHaveBeenCalled()
  })

  test("a tenant without an owner is noOwner", async () => {
    findById.mockResolvedValue({ id: "42", ownerId: null })
    await expect(reserveSubAccountSlot("42")).resolves.toEqual({
      ok: false,
      reason: "noOwner",
    })
    expect(tryConsume).not.toHaveBeenCalled()
  })

  test("consumes the owner's subAccounts pool", async () => {
    await expect(reserveSubAccountSlot("42")).resolves.toEqual({ ok: true })
    expect(tryConsume).toHaveBeenCalledWith({
      userId: "owner-1",
      metric: "subAccounts",
    })
  })

  test("a refused consume is limitReached", async () => {
    tryConsume.mockResolvedValue({ ok: false })
    await expect(reserveSubAccountSlot("42")).resolves.toEqual({
      ok: false,
      reason: "limitReached",
    })
  })
})

describe("releaseSubAccountSlot", () => {
  test("releases back to the owner's pool", async () => {
    await releaseSubAccountSlot("42")
    expect(release).toHaveBeenCalledWith({
      userId: "owner-1",
      metric: "subAccounts",
    })
  })

  test("is a no-op for root, off-cloud and ownerless tenants", async () => {
    await releaseSubAccountSlot("1")
    isCloud.mockReturnValue(false)
    await releaseSubAccountSlot("42")
    isCloud.mockReturnValue(true)
    findById.mockResolvedValue({ id: "42", ownerId: null })
    await releaseSubAccountSlot("42")
    expect(release).not.toHaveBeenCalled()
  })
})

describe("isTenantSignupPlanReady", () => {
  test("root and off-cloud are always ready", async () => {
    await expect(isTenantSignupPlanReady("1")).resolves.toBe(true)
    isCloud.mockReturnValue(false)
    await expect(isTenantSignupPlanReady("42")).resolves.toBe(true)
    expect(storeGet).not.toHaveBeenCalled()
  })

  test("reflects whether the tenant has a default plan", async () => {
    storeGet.mockResolvedValue({ planName: "Free" })
    await expect(isTenantSignupPlanReady("42")).resolves.toBe(true)
    storeGet.mockResolvedValue(null)
    await expect(isTenantSignupPlanReady("42")).resolves.toBe(false)
  })

  test("a store error propagates instead of reading as no plan", async () => {
    storeGet.mockRejectedValue(new Error("redis down"))
    await expect(isTenantSignupPlanReady("42")).rejects.toThrow("redis down")
  })
})
