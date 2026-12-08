import { describe, expect, test } from "vitest"
import { parseTextList } from "../parse-text-list"

const asTyped = (raw: string) => raw

describe("parseTextList", () => {
  test("splits on line breaks, tabs, commas and semicolons, never on spaces", () => {
    const parsed = parseTextList("a b\nc,d;e\tf\r\ng", asTyped)

    expect(parsed.values).toEqual(["a b", "c", "d", "e", "f", "g"])
  })

  test("keeps commas and semicolons inside free-text ids, splitting on lines only", () => {
    const parsed = parseTextList("order-1,2\r\nref;7\tsku-3", asTyped, {
      freeText: true,
    })

    expect(parsed.values).toEqual(["order-1,2", "ref;7", "sku-3"])
  })

  test("normalizes, drops repeats and keeps invalid values as typed", () => {
    const digitsOnly = (raw: string) => raw.replace(/\D/g, "") || null
    const parsed = parseTextList("+84 1\n841\nabc\nabc", digitsOnly)

    expect(parsed).toEqual({ values: ["841"], invalid: ["abc"], duplicates: 2 })
  })
})
