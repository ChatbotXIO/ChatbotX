import { describe, expect, it } from "vitest"
import {
  licenseLimitPoliciesSchema,
  licensePayloadSchema,
  resolveLicenseLimit,
} from "../src/enterprise/license/schema"

const base = {
  sub: "c",
  iss: "i",
  iat: 1,
  exp: 2,
  customerName: "Acme",
  tier: "enterprise" as const,
  features: [],
  limits: { maxWorkspaces: null, maxSeats: null, maxChannels: null },
  licenseId: "l1",
}

describe("license schema", () => {
  it("accepts an old token without the new optional fields", () => {
    expect(licensePayloadSchema.safeParse(base).success).toBe(true)
  })

  it("accepts the new fields", () => {
    const parsed = licensePayloadSchema.safeParse({
      ...base,
      limits: { ...base.limits, maxMonthlyActiveContacts: 1000 },
      limitPolicies: {
        maxMonthlyActiveContacts: { warnAtPercent: 80, hardAtPercent: 110 },
      },
      licenseEndsAt: "2027-01-01T00:00:00.000Z",
      delivery: "online",
    })
    expect(parsed.success).toBe(true)
  })

  it.each([
    { warnAtPercent: 0, hardAtPercent: 110 },
    { warnAtPercent: 80, hardAtPercent: 99 },
    { warnAtPercent: 80, hardAtPercent: 201 },
    { warnAtPercent: 101, hardAtPercent: 110 },
    { warnAtPercent: Number.NaN, hardAtPercent: 110 },
  ])("rejects malformed policy %o", (policy) => {
    expect(
      licenseLimitPoliciesSchema.safeParse({ maxSeats: policy }).success,
    ).toBe(false)
  })

  it("resolves limits with ceil rounding and treats missing as unlimited", () => {
    const license = {
      limits: { maxWorkspaces: 3, maxMonthlyActiveContacts: 15 },
      limitPolicies: null,
    }
    expect(resolveLicenseLimit(license, "maxWorkspaces")).toEqual({
      limit: 3,
      hardCeiling: 3,
      warnAt: 3,
    })
    expect(resolveLicenseLimit(license, "maxMonthlyActiveContacts")).toEqual({
      limit: 15,
      hardCeiling: 17,
      warnAt: 12,
    })
    expect(resolveLicenseLimit(license, "maxSeats")).toBeNull()
    expect(resolveLicenseLimit({ limits: null }, "maxSeats")).toBeNull()
  })

  it("drops unknown features instead of failing the license", () => {
    const parsed = licensePayloadSchema.safeParse({
      ...base,
      features: ["sso", "someFutureFeature"],
    })
    expect(parsed.success).toBe(true)
    expect(parsed.data?.features).toEqual(["sso"])
  })

  it("drops unknown limit-policy keys instead of failing the license", () => {
    const parsed = licensePayloadSchema.safeParse({
      ...base,
      limitPolicies: {
        someFutureLimit: { warnAtPercent: 80, hardAtPercent: 100 },
        maxSeats: { warnAtPercent: 80, hardAtPercent: 110 },
      },
    })
    expect(parsed.success).toBe(true)
    expect(parsed.data?.limitPolicies).toEqual({
      maxSeats: { warnAtPercent: 80, hardAtPercent: 110 },
    })
  })

  it("still rejects a malformed policy for a known key", () => {
    const parsed = licensePayloadSchema.safeParse({
      ...base,
      limitPolicies: { maxSeats: { warnAtPercent: 80, hardAtPercent: 99 } },
    })
    expect(parsed.success).toBe(false)
  })
})
