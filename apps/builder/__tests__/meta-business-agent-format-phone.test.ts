import { describe, expect, it } from "vitest"
import { formatDisplayPhone } from "@/features/meta-business-agent/lib/format-display-phone"

describe("formatDisplayPhone", () => {
  it("formats a digits-only number internationally", () => {
    expect(formatDisplayPhone("558876072472")).toBe("+55 88 7607 2472")
  })

  it("reformats an already formatted number", () => {
    expect(formatDisplayPhone("+1 (415) 555-2671")).toBe("+1 415 555 2671")
  })

  it("keeps an unparsable value unchanged", () => {
    expect(formatDisplayPhone("not a number")).toBe("not a number")
  })

  it("keeps an empty value empty", () => {
    expect(formatDisplayPhone("")).toBe("")
  })
})
