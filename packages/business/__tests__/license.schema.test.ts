import { describe, expect, it } from "vitest"
import {
  licenseActivateRequestSchema,
  licenseActivateResponseSchema,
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

  it.each([
    ["an empty", ""],
    ["a non-string", 123],
  ])("reads %s planName as absent instead of failing", (_name, planName) => {
    const parsed = licensePayloadSchema.safeParse({ ...base, planName })
    expect(parsed.success).toBe(true)
    expect(parsed.data?.planName).toBeUndefined()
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

describe("license activation schemas", () => {
  const base = {
    installationId: "0198f6a0-0000-7000-8000-000000000000",
    customerEmail: "admin@acme.test",
    customerName: "Acme Admin",
  }
  const request = { ...base, codes: ["  ABCD-1234  ", "EFGH-5678"] }

  it("trims the codes of a valid request", () => {
    expect(licenseActivateRequestSchema.parse(request).codes).toEqual([
      "ABCD-1234",
      "EFGH-5678",
    ])
  })

  it("reads a legacy single code as a list of one", () => {
    const parsed = licenseActivateRequestSchema.parse({
      ...base,
      code: "  ABCD-1234 ",
    })
    expect(parsed.codes).toEqual(["ABCD-1234"])
    expect(parsed).not.toHaveProperty("code")
  })

  it.each([
    ["no codes", { codes: [] }],
    ["neither field", {}],
    ["21 codes", { codes: Array.from({ length: 21 }, (_, i) => `code-${i}`) }],
    ["a duplicate", { codes: ["ABCD-1234", " abcd-1234"] }],
    ["a short code", { codes: ["ab"] }],
    ["installationId", { codes: ["ABCD-1234"], installationId: "not-a-uuid" }],
    ["customerEmail", { codes: ["ABCD-1234"], customerEmail: "nobody" }],
    ["customerName", { codes: ["ABCD-1234"], customerName: "   " }],
  ])("refuses %s", (_name, over) => {
    expect(
      licenseActivateRequestSchema.safeParse({ ...base, ...over }).success,
    ).toBe(false)
  })

  it("accepts exactly 20 codes", () => {
    expect(
      licenseActivateRequestSchema.safeParse({
        ...base,
        codes: Array.from({ length: 20 }, (_, i) => `code-${i}`),
      }).success,
    ).toBe(true)
  })

  it("parses a response and refuses one without a token", () => {
    const response = { token: "t", licenseId: "l1", alreadyActivated: false }
    expect(licenseActivateResponseSchema.parse(response)).toEqual(response)
    expect(
      licenseActivateResponseSchema.safeParse({ ...response, token: "" })
        .success,
    ).toBe(false)
  })
})
