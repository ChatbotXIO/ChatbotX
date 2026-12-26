import { describe, expect, test } from "vitest"
import {
  type AdsAttentionObject,
  ATTENTION_RULES,
} from "../src/ads-attention/classification"

const storedObject = (
  overrides: Partial<AdsAttentionObject>,
): AdsAttentionObject => ({
  level: "ad",
  status: "withIssues",
  effectiveStatus: null,
  providerStatus: null,
  reviewStatus: null,
  statusReasons: [],
  ...overrides,
})

describe("Meta attention rules", () => {
  const rules = ATTENTION_RULES.meta

  test.each([
    ["2", "failing"],
    ["101", "failing"],
    ["1", "healthy"],
    ["9", "healthy"],
    ["201", "unknown"],
    [null, "unknown"],
  ])("availability of account_status %s is %s", (providerStatus, state) => {
    expect(rules.judgeAccountAvailability(providerStatus).state).toBe(state)
  })

  test.each([
    ["3", "failing"],
    ["8", "failing"],
    ["1", "healthy"],
    ["2", "unknown"],
  ])("billing of account_status %s is %s", (providerStatus, state) => {
    expect(rules.judgeAccountBilling(providerStatus).state).toBe(state)
  })

  test("a disapproved ad is rejected; an ad waiting for billing gets no item of its own", () => {
    expect(
      rules.judgeObject(storedObject({ effectiveStatus: "DISAPPROVED" })),
    ).toEqual({
      rejected: { state: "failing", reasonCode: "DISAPPROVED" },
      deliveryIssue: { state: "healthy" },
    })
    expect(
      rules.judgeObject(
        storedObject({ effectiveStatus: "PENDING_BILLING_INFO" }),
      ),
    ).toEqual({
      rejected: { state: "healthy" },
      deliveryIssue: { state: "healthy" },
    })
  })

  test("an object with issues carries its first issues_info code; a campaign has no rejected kind", () => {
    expect(
      rules.judgeObject(
        storedObject({
          level: "campaign",
          effectiveStatus: "WITH_ISSUES",
          statusReasons: ["1815694"],
        }),
      ),
    ).toEqual({
      rejected: undefined,
      deliveryIssue: { state: "failing", reasonCode: "1815694" },
    })
  })

  test("an unknown effective status is unknown, never healthy", () => {
    expect(
      rules.judgeObject(storedObject({ effectiveStatus: "SOMETHING_NEW" })),
    ).toEqual({
      rejected: { state: "unknown" },
      deliveryIssue: { state: "unknown" },
    })
  })
})

describe("Google attention rules", () => {
  const rules = ATTENTION_RULES.google

  test.each([
    ["SUSPENDED", "failing"],
    ["CANCELED", "failing"],
    ["CLOSED", "failing"],
    ["ENABLED", "healthy"],
    ["UNKNOWN", "unknown"],
    ["UNSPECIFIED", "unknown"],
    [null, "unknown"],
  ])("availability of customer %s is %s", (providerStatus, state) => {
    expect(rules.judgeAccountAvailability(providerStatus).state).toBe(state)
  })

  test("billing is always unknown (no documented signal)", () => {
    expect(rules.judgeAccountBilling("ENABLED").state).toBe("unknown")
  })

  test.each([
    ["DISAPPROVED", "failing"],
    ["APPROVED_LIMITED", "healthy"],
    ["UNKNOWN", "unknown"],
    [null, "unknown"],
  ])("ad approval %s is %s", (reviewStatus, state) => {
    expect(
      rules.judgeObject(storedObject({ reviewStatus })).rejected?.state,
    ).toBe(state)
  })

  test.each([
    ["NOT_ELIGIBLE", "failing"],
    ["MISCONFIGURED", "failing"],
    ["LIMITED", "healthy"],
    ["UNSPECIFIED", "unknown"],
  ])("campaign primary_status %s is %s", (providerStatus, state) => {
    expect(
      rules.judgeObject(storedObject({ level: "campaign", providerStatus }))
        .deliveryIssue?.state,
    ).toBe(state)
  })
})

describe("TikTok attention rules", () => {
  test("are written down but off until seen on a real payload", () => {
    expect(ATTENTION_RULES.tiktok.isEnabled).toBe(false)
  })
})
