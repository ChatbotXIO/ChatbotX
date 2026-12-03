import { describe, expect, test } from "vitest"
import { toTwelveHourPattern } from "../src/lib/twelve-hour-pattern"

describe("toTwelveHourPattern", () => {
  test.each([
    ["yyyy-MM-dd HH:mm", "yyyy-MM-dd h:mm a"],
    ["yyyy-MM-dd HH:mm:ss", "yyyy-MM-dd h:mm:ss a"],
  ])("derives the 12-hour twin of %s", (pattern, expected) => {
    expect(toTwelveHourPattern(pattern)).toBe(expected)
  })

  test("leaves a pattern without a 24-hour token unchanged", () => {
    expect(toTwelveHourPattern("yyyy-MM-dd")).toBe("yyyy-MM-dd")
  })
})
