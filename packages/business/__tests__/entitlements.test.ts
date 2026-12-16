import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getLicenseStatus: vi.fn(),
  isCloud: vi.fn(),
  isEnterprise: vi.fn(),
}))

vi.mock("../src/keys", () => ({
  isCloud: mocks.isCloud,
  isEnterprise: mocks.isEnterprise,
}))

vi.mock("../src/enterprise/license/service", () => ({
  getLicenseStatus: mocks.getLicenseStatus,
  isLicenseEntitled: (state: string) => state === "valid" || state === "grace",
}))

describe("enterprise entitlements", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.isCloud.mockReturnValue(false)
    mocks.isEnterprise.mockReturnValue(false)
    mocks.getLicenseStatus.mockResolvedValue({ state: "missing" })
  })

  test("disables enterprise features for cloud without a valid license", async () => {
    mocks.isCloud.mockReturnValue(true)
    const { hasEnterpriseFeatures } = await import("../src/user/entitlements")

    await expect(hasEnterpriseFeatures()).resolves.toBe(false)
    expect(mocks.getLicenseStatus).toHaveBeenCalled()
  })

  test("enables enterprise features for cloud with a valid license", async () => {
    mocks.isCloud.mockReturnValue(true)
    mocks.getLicenseStatus.mockResolvedValue({ state: "valid" })
    const { hasEnterpriseFeatures } = await import("../src/user/entitlements")

    await expect(hasEnterpriseFeatures()).resolves.toBe(true)
  })

  test("disables enterprise features for community", async () => {
    const { hasEnterpriseFeatures } = await import("../src/user/entitlements")

    await expect(hasEnterpriseFeatures()).resolves.toBe(false)
    expect(mocks.getLicenseStatus).not.toHaveBeenCalled()
  })

  test("enables enterprise features only when the license is valid", async () => {
    mocks.isEnterprise.mockReturnValue(true)
    const { hasEnterpriseFeatures } = await import("../src/user/entitlements")

    await expect(hasEnterpriseFeatures()).resolves.toBe(false)

    mocks.getLicenseStatus.mockResolvedValue({ state: "valid" })
    await expect(hasEnterpriseFeatures()).resolves.toBe(true)
  })

  test("treats an expired license as disabled", async () => {
    mocks.isEnterprise.mockReturnValue(true)
    mocks.getLicenseStatus.mockResolvedValue({ state: "expired" })
    const { hasEnterpriseFeatures } = await import("../src/user/entitlements")

    await expect(hasEnterpriseFeatures()).resolves.toBe(false)
  })

  test("treats a grace-period license as enabled", async () => {
    mocks.isEnterprise.mockReturnValue(true)
    mocks.getLicenseStatus.mockResolvedValue({ state: "grace" })
    const { hasEnterpriseFeatures } = await import("../src/user/entitlements")

    await expect(hasEnterpriseFeatures()).resolves.toBe(true)
  })
})

describe("isBillingEnabled", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.isCloud.mockReturnValue(false)
    mocks.isEnterprise.mockReturnValue(false)
    mocks.getLicenseStatus.mockResolvedValue({ state: "missing" })
  })

  const licensed = (state: string, features: string[]) =>
    mocks.getLicenseStatus.mockResolvedValue({ state, features })

  test("is always on for cloud, without reading the license", async () => {
    mocks.isCloud.mockReturnValue(true)
    const { isBillingEnabled } = await import("../src/user/entitlements")

    await expect(isBillingEnabled()).resolves.toBe(true)
    expect(mocks.getLicenseStatus).not.toHaveBeenCalled()
  })

  test.each([
    "valid",
    "grace",
  ])("is on for enterprise with a %s license listing billing", async (state) => {
    mocks.isEnterprise.mockReturnValue(true)
    licensed(state, ["billing"])
    const { isBillingEnabled } = await import("../src/user/entitlements")

    await expect(isBillingEnabled()).resolves.toBe(true)
  })

  test("is off for enterprise without the billing feature", async () => {
    mocks.isEnterprise.mockReturnValue(true)
    licensed("valid", ["sso"])
    const { isBillingEnabled } = await import("../src/user/entitlements")

    await expect(isBillingEnabled()).resolves.toBe(false)
  })

  test("is off for enterprise with an expired license", async () => {
    mocks.isEnterprise.mockReturnValue(true)
    licensed("expired", ["billing"])
    const { isBillingEnabled } = await import("../src/user/entitlements")

    await expect(isBillingEnabled()).resolves.toBe(false)
  })

  test.each([
    "invalid",
    "missing",
  ])("is off for enterprise with a %s license", async (state) => {
    mocks.isEnterprise.mockReturnValue(true)
    licensed(state, [])
    const { isBillingEnabled } = await import("../src/user/entitlements")

    await expect(isBillingEnabled()).resolves.toBe(false)
  })

  test("is off for community even with a billing license", async () => {
    licensed("valid", ["billing"])
    const { isBillingEnabled } = await import("../src/user/entitlements")

    await expect(isBillingEnabled()).resolves.toBe(false)
    expect(mocks.getLicenseStatus).not.toHaveBeenCalled()
  })
})

describe("assertEnterpriseFeatures", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.isCloud.mockReturnValue(false)
    mocks.isEnterprise.mockReturnValue(false)
    mocks.getLicenseStatus.mockResolvedValue({ state: "missing" })
  })

  test("throws enterpriseFeatureRequired (403) on community", async () => {
    const { assertEnterpriseFeatures } = await import(
      "../src/user/entitlements"
    )

    await expect(assertEnterpriseFeatures()).rejects.toMatchObject({
      code: "enterpriseFeatureRequired",
      httpStatusCode: 403,
    })
  })

  test("throws when enterprise edition has no valid license", async () => {
    mocks.isEnterprise.mockReturnValue(true)
    const { assertEnterpriseFeatures } = await import(
      "../src/user/entitlements"
    )

    await expect(assertEnterpriseFeatures()).rejects.toMatchObject({
      code: "enterpriseFeatureRequired",
    })
  })

  test("resolves when the license is valid", async () => {
    mocks.isEnterprise.mockReturnValue(true)
    mocks.getLicenseStatus.mockResolvedValue({ state: "valid" })
    const { assertEnterpriseFeatures } = await import(
      "../src/user/entitlements"
    )

    await expect(assertEnterpriseFeatures()).resolves.toBeUndefined()
  })
})

describe("hasLicenseFeature / assertLicenseFeature", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.isCloud.mockReturnValue(false)
    mocks.isEnterprise.mockReturnValue(true)
  })

  test("true only when an entitled license lists the feature", async () => {
    const { hasLicenseFeature } = await import("../src/user/entitlements")
    mocks.getLicenseStatus.mockResolvedValue({
      state: "valid",
      features: ["sso"],
    })
    await expect(hasLicenseFeature("sso")).resolves.toBe(true)
    await expect(hasLicenseFeature("auditLog")).resolves.toBe(false)
  })

  test("a grace-period license keeps its features", async () => {
    const { hasLicenseFeature } = await import("../src/user/entitlements")
    mocks.getLicenseStatus.mockResolvedValue({
      state: "grace",
      features: ["sso"],
    })
    await expect(hasLicenseFeature("sso")).resolves.toBe(true)
  })

  test.each([
    "expired",
    "missing",
    "invalid",
  ])("false when the license is %s, even if the claim lists it", async (state) => {
    const { hasLicenseFeature } = await import("../src/user/entitlements")
    mocks.getLicenseStatus.mockResolvedValue({ state, features: ["sso"] })
    await expect(hasLicenseFeature("sso")).resolves.toBe(false)
  })

  test("false on community without reading the license", async () => {
    mocks.isEnterprise.mockReturnValue(false)
    const { hasLicenseFeature } = await import("../src/user/entitlements")
    await expect(hasLicenseFeature("sso")).resolves.toBe(false)
    expect(mocks.getLicenseStatus).not.toHaveBeenCalled()
  })

  test("assertLicenseFeature throws 403 without the feature", async () => {
    const { assertLicenseFeature } = await import("../src/user/entitlements")
    mocks.getLicenseStatus.mockResolvedValue({ state: "valid", features: [] })
    await expect(assertLicenseFeature("auditLog")).rejects.toMatchObject({
      code: "enterpriseFeatureRequired",
    })
    mocks.getLicenseStatus.mockResolvedValue({
      state: "valid",
      features: ["auditLog"],
    })
    await expect(assertLicenseFeature("auditLog")).resolves.toBeUndefined()
  })
})
