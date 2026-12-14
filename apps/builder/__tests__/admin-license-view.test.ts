import { describe, expect, test } from "vitest"
import {
  contractSummary,
  refreshOutcomeLabelKey,
  stateTone,
  usageView,
} from "../src/enterprise/features/platform-license/license-view"

describe("stateTone", () => {
  test.each([
    ["valid", "secondary"],
    ["grace", "outline"],
    ["expired", "destructive"],
    ["invalid", "destructive"],
    ["missing", "outline"],
  ] as const)("%s uses the %s badge", (state, variant) => {
    expect(stateTone(state).badgeVariant).toBe(variant)
  })

  test("grace and valid carry their own colour class", () => {
    expect(stateTone("valid").className).toContain("emerald")
    expect(stateTone("grace").className).toContain("amber")
    expect(stateTone("missing").className).toBe("")
  })
})

describe("refreshOutcomeLabelKey", () => {
  test("success outcomes", () => {
    expect(refreshOutcomeLabelKey("refreshed")).toEqual({ key: "refreshed" })
    expect(refreshOutcomeLabelKey("unchanged")).toEqual({ key: "unchanged" })
  })

  test("known failure reason", () => {
    expect(refreshOutcomeLabelKey("failed:superseded")).toEqual({
      key: "failed",
      reason: "superseded",
    })
  })

  test("http failure carries its status", () => {
    expect(refreshOutcomeLabelKey("failed:http_503")).toEqual({
      key: "failed",
      reason: "http",
      httpStatus: 503,
    })
  })

  test("an unknown reason or outcome becomes unknown, never raw", () => {
    expect(refreshOutcomeLabelKey("failed:weird")).toEqual({
      key: "failed",
      reason: "unknown",
    })
    expect(refreshOutcomeLabelKey("???")).toEqual({
      key: "failed",
      reason: "unknown",
    })
  })

  test("skipped maps a state reason to noLicense", () => {
    expect(refreshOutcomeLabelKey("skipped:disabled").reason).toBe("disabled")
    expect(refreshOutcomeLabelKey("skipped:missing").reason).toBe("noLicense")
  })
})

describe("usageView", () => {
  test.each([
    ["ok", 10, 100, 10],
    ["warn", 85, 100, 85],
    ["blocked", 120, 100, 100],
  ] as const)("%s health", (health, used, limit, percent) => {
    expect(usageView({ health, used, limit }, false)).toEqual({
      percent,
      tone: health,
      label: health,
    })
  })

  test("unlimited health is null", () => {
    expect(
      usageView({ health: "unlimited", used: 5, limit: null }, false),
    ).toBeNull()
  })

  test("no license is null", () => {
    expect(usageView({ health: "ok", used: 0, limit: 10 }, true)).toBeNull()
  })

  test("a zero limit does not divide by zero", () => {
    expect(
      usageView({ health: "blocked", used: 1, limit: 0 }, false)?.percent,
    ).toBe(100)
    expect(usageView({ health: "ok", used: 0, limit: 0 }, false)?.percent).toBe(
      0,
    )
  })
})

describe("contractSummary", () => {
  const base = {
    daysRemaining: 30,
    graceEndsAt: "2027-01-01T00:00:00.000Z",
    licenseEndsAt: "2026-12-31T00:00:00.000Z",
  }
  test("shows grace end only in grace", () => {
    expect(contractSummary({ ...base, state: "grace" }).graceEndsAt).toBe(
      base.graceEndsAt,
    )
    expect(contractSummary({ ...base, state: "valid" }).graceEndsAt).toBeNull()
  })
  test("lifetime when the contract end is null", () => {
    expect(
      contractSummary({ ...base, licenseEndsAt: null, state: "valid" })
        .lifetime,
    ).toBe(true)
    expect(contractSummary({ ...base, state: "valid" }).lifetime).toBe(false)
    expect(
      contractSummary({ ...base, licenseEndsAt: null, state: "missing" })
        .lifetime,
    ).toBe(false)
  })
})
