// @vitest-environment node

import { describe, expect, test } from "vitest"
import {
  creditsToMilli,
  grossMargin,
} from "../src/features/ai-platform/lib/margin"

describe("AI Platform gross margin", () => {
  test("credit strings become exact milli-credits", () => {
    expect(creditsToMilli("1.418")).toBe(1418)
    expect(creditsToMilli("0.059")).toBe(59)
    expect(creditsToMilli("12")).toBe(12_000)
    expect(creditsToMilli("0.5")).toBe(500)
    expect(creditsToMilli("-0.002")).toBe(-2)
    expect(creditsToMilli("abc")).toBeUndefined()
  })

  test("margin = credits as micro-USD − cost, without float drift", () => {
    // 0.1 + 0.2 style values: 0.3 credits = 300 micro-USD.
    expect(grossMargin({ creditsCharged: "0.300", costMicroUsd: 231 })).toEqual(
      {
        microUsd: 69,
        ratio: 0.23,
      },
    )
    // Large totals stay exact.
    expect(
      grossMargin({
        creditsCharged: "123456789.123",
        costMicroUsd: 94_966_760_864,
      }),
    ).toMatchObject({ microUsd: 28_490_028_259 })
  })

  test("free usage has a negative margin and no ratio", () => {
    expect(grossMargin({ creditsCharged: "0.000", costMicroUsd: 45 })).toEqual({
      microUsd: -45,
      ratio: undefined,
    })
  })
})
