import { describe, expect, test } from "vitest"
import { findPlaceholders } from "../src/post-placeholders"

describe("findPlaceholders", () => {
  test("returns the names written between square brackets", () => {
    expect(findPlaceholders("Giá [GIÁ] một ly, tại [ĐỊA CHỈ]")).toEqual([
      "GIÁ",
      "ĐỊA CHỈ",
    ])
  })

  test("ignores a markdown link", () => {
    expect(findPlaceholders("[link](http://a)")).toEqual([])
  })

  test("returns an empty list for an empty string", () => {
    expect(findPlaceholders("")).toEqual([])
  })

  test("lists a repeated placeholder once, in order of first appearance", () => {
    expect(findPlaceholders("[GIÁ] rồi [NGÀY], nhắc lại [GIÁ]")).toEqual([
      "GIÁ",
      "NGÀY",
    ])
  })

  test("skips empty brackets and does not span lines", () => {
    expect(findPlaceholders("[] [  ] [a\nb]")).toEqual([])
  })
})
