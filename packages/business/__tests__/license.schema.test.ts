import { describe, expect, it } from "vitest"
import {
  licenseLimitPoliciesSchema,
  licensePayloadSchema,
  resolveLicenseLimitsByMetric,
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
  ])("drops malformed policy %o, keeping the valid ones", (policy) => {
    const parsed = licenseLimitPoliciesSchema.safeParse({
      maxSeats: policy,
      maxChannels: { warnAtPercent: 100, hardAtPercent: 100 },
    })
    expect(parsed.success).toBe(true)
    expect(parsed.data).toEqual({
      maxChannels: { warnAtPercent: 100, hardAtPercent: 100 },
    })
  })

  it("resolves limits with ceil rounding and treats missing as unlimited", () => {
    const license = {
      limits: { maxWorkspaces: 3, maxMonthlyActiveContacts: 15 },
      limitPolicies: null,
    }
    const resolve = (
      source: Parameters<typeof resolveLicenseLimitsByMetric>[0],
      key: string,
    ) =>
      resolveLicenseLimitsByMetric(source).find((entry) => entry.key === key)
        ?.resolved
    expect(resolve(license, "maxWorkspaces")).toEqual({
      limit: 3,
      hardCeiling: 3,
      warnAt: 3,
    })
    expect(resolve(license, "maxMonthlyActiveContacts")).toEqual({
      limit: 15,
      hardCeiling: 17,
      warnAt: 12,
    })
    expect(resolve(license, "maxSeats")).toBeNull()
    expect(resolve({ limits: null }, "maxSeats")).toBeNull()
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

  it("drops a malformed policy for a known key; its default applies", () => {
    const parsed = licensePayloadSchema.safeParse({
      ...base,
      limitPolicies: {
        maxSeats: { warnAtPercent: 80, hardAtPercent: 99 },
        maxChannels: { warnAtPercent: 90, hardAtPercent: 100 },
      },
    })
    expect(parsed.success).toBe(true)
    expect(parsed.data?.limitPolicies).toEqual({
      maxChannels: { warnAtPercent: 90, hardAtPercent: 100 },
    })
  })

  it("reads an unknown delivery mode as absent instead of failing", () => {
    const parsed = licensePayloadSchema.safeParse({
      ...base,
      delivery: "satellite",
    })
    expect(parsed.success).toBe(true)
    expect(parsed.data?.delivery).toBeUndefined()
  })

  it("keeps the tier strict", () => {
    expect(
      licensePayloadSchema.safeParse({ ...base, tier: "platinum" }).success,
    ).toBe(false)
  })
})
