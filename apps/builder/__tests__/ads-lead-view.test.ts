import { ORPCError } from "@orpc/client"
import { describe, expect, test } from "vitest"
import {
  shouldRetryLeadRead,
  trimLeadValue,
} from "@/features/ads/lib/lead-view"

describe("lead view helpers", () => {
  test.each([
    ["1250000.500000", "1250000.5"],
    ["10.000000", "10"],
    ["0.000000", "0"],
    ["120", "120"],
  ])("a stored value %s is shown as %s", (stored, shown) => {
    expect(trimLeadValue(stored)).toBe(shown)
  })

  test("a backfill still running or a missing permission is shown at once, a passing failure is retried", () => {
    expect(
      shouldRetryLeadRead(0, new ORPCError("adsLeadsBackfillPending")),
    ).toBe(false)
    expect(shouldRetryLeadRead(0, new ORPCError("FORBIDDEN"))).toBe(false)
    expect(shouldRetryLeadRead(0, new Error("network"))).toBe(true)
    expect(shouldRetryLeadRead(3, new Error("network"))).toBe(false)
  })
})
