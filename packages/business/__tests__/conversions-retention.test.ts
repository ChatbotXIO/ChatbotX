import { describe, expect, test } from "vitest"
import {
  foldBeforeDate,
  statRetentionCutoffDate,
} from "../src/conversions/local-days"

describe("conversion retention boundaries", () => {
  test("folds whole months: the first of the month 13 months back", () => {
    expect(foldBeforeDate(new Date("2026-12-04T10:00:00Z"))).toBe("2025-11-01")
    expect(foldBeforeDate(new Date("2026-01-31T23:59:59Z"))).toBe("2024-12-01")
  })

  test("the 10-year cutoff is the same calendar day ten years back", () => {
    expect(statRetentionCutoffDate(new Date("2026-12-04T10:00:00Z"))).toBe(
      "2016-12-04",
    )
  })
})
