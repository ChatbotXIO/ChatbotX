import { describe, expect, test } from "vitest"
import { adAccountBlockerOf, judgePaymentMethod } from "../account-blocker"

const ADVERTISER = ["ADVERTISE", "ANALYZE"]
const ADMIN = ["MANAGE", "ADVERTISE", "ANALYZE"]
const ANALYST = ["ANALYZE"]

describe("adAccountBlockerOf", () => {
  test.each([
    [1, true, null],
    // Meta: ads can run or be in review in 1 (active), 8 (pending settlement) and 9 (in grace period).
    [8, true, null],
    [9, true, null],
    [2, true, "disabled"],
    [3, true, "unsettled"],
    [7, true, "inReview"],
    [100, true, "closed"],
    [101, true, "closed"],
    [201, true, "unavailable"],
    [1, false, "noPaymentMethod"],
    [9, false, "noPaymentMethod"],
    // A status problem is the more actionable answer, whatever the payment method.
    [2, false, "disabled"],
  ])("status %i, payment method %s -> %s", (accountStatus, hasPaymentMethod, blocker) => {
    expect(
      adAccountBlockerOf({ accountStatus, hasPaymentMethod, userTasks: ADMIN }),
    ).toBe(blocker)
  })

  test("an unknown payment method (an entry from before it was read) never blocks", () => {
    expect(
      adAccountBlockerOf({ accountStatus: 1, userTasks: ADMIN }),
    ).toBeNull()
  })

  test("a user with ANALYZE alone is told they cannot advertise, not that the payment method is missing", () => {
    // Meta does not send funding_source to such a user (seen live 2026-12-25).
    expect(
      adAccountBlockerOf({
        accountStatus: 1,
        hasPaymentMethod: false,
        userTasks: ANALYST,
      }),
    ).toBe("noAdvertiseAccess")
  })

  test("no tasks at all is no advertise access", () => {
    expect(
      adAccountBlockerOf({
        accountStatus: 1,
        hasPaymentMethod: true,
        userTasks: [],
      }),
    ).toBe("noAdvertiseAccess")
  })

  test("ADVERTISE without MANAGE still blocks a missing payment method", () => {
    expect(
      adAccountBlockerOf({
        accountStatus: 1,
        hasPaymentMethod: false,
        userTasks: ADVERTISER,
      }),
    ).toBe("noPaymentMethod")
  })

  test("MANAGE alone counts as advertise access", () => {
    expect(
      adAccountBlockerOf({
        accountStatus: 1,
        hasPaymentMethod: true,
        userTasks: ["MANAGE"],
      }),
    ).toBeNull()
  })

  test("without user_tasks a missing payment method is unknown and never blocks", () => {
    expect(
      adAccountBlockerOf({ accountStatus: 1, hasPaymentMethod: false }),
    ).toBeNull()
  })

  test("an account status problem wins over missing advertise access", () => {
    expect(adAccountBlockerOf({ accountStatus: 2, userTasks: ANALYST })).toBe(
      "disabled",
    )
  })
})

describe("judgePaymentMethod (what durable attention may record as paymentBlocker)", () => {
  test.each([
    [ADVERTISER, false, "missing"],
    [ADMIN, false, "missing"],
    [ADVERTISER, true, "present"],
    // Meta hides `funding_source` from a report-only user: never "missing".
    [ANALYST, false, "unknown"],
    [ANALYST, true, "unknown"],
    // No `user_tasks`: the payment method is unknown.
    [undefined, false, "unknown"],
    [undefined, true, "unknown"],
  ] as const)("user_tasks %j with a payment method %s is %s", (userTasks, hasPaymentMethod, expected) => {
    expect(
      judgePaymentMethod({
        accountStatus: 1,
        userTasks: userTasks ? [...userTasks] : undefined,
        hasPaymentMethod,
      }),
    ).toBe(expected)
  })

  // Meta omits `funding_source` on an account that cannot run ads: never "missing".
  test.each([
    2, 3, 7, 100, 101,
  ])("account_status %i without a payment method is unknown", (accountStatus) => {
    expect(
      judgePaymentMethod({
        accountStatus,
        userTasks: [...ADMIN],
        hasPaymentMethod: false,
      }),
    ).toBe("unknown")
  })
})
