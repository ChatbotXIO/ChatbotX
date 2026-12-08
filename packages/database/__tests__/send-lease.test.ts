import { describe, expect, test } from "vitest"
import { agoMs } from "../src/repositories/send-lease"

describe("agoMs", () => {
  test.each([
    ["a Date from an old caller", new Date()],
    ["undefined", undefined],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
  ])("refuses %s instead of rendering it into SQL", (_label, value) => {
    expect(() => agoMs(value as never)).toThrow(TypeError)
  })

  test("accepts any finite number, a negative one too (a threshold in the future)", () => {
    expect(() => agoMs(900_000)).not.toThrow()
    expect(() => agoMs(-60_000)).not.toThrow()
  })
})
