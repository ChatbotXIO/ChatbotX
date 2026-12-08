import { describe, expect, test } from "vitest"
import { matchProductImportHeaders } from "../src/modules/products/header-match"
import { normalizeImportHeader } from "../src/utils"

describe("product import header matching", () => {
  test.each([
    ["Tên sản phẩm", "name"],
    ["TÊN SẢN PHẨM ", "name"],
    ["Mã sản phẩm", "sku"],
    ["SKU", "sku"],
    ["Giá bán", "price"],
    ["Price", "price"],
    ["Product URL", "productUrl"],
    ["Link sản phẩm", "productUrl"],
  ])("maps %s to %s", (header, field) => {
    expect(matchProductImportHeaders([header])).toHaveProperty(field, header)
  })

  test("does not guess an unsupported header", () => {
    expect(matchProductImportHeaders(["Đơn vị tính"])).toEqual({})
  })

  test.each([
    ["日本語name", "name"],
    ["商品名 (name)", "name"],
    ["Tên sản phẩm", "name"],
  ])("a header that mixes a script with Latin words, %s, still maps to %s", (header, field) => {
    expect(matchProductImportHeaders([header])).toEqual({ [field]: header })
  })

  test("uses a duplicate source header only once", () => {
    const mapping = matchProductImportHeaders(["SKU", "SKU"])
    expect(Object.values(mapping)).toEqual(["SKU"])
  })

  test.each([
    ["đ", "d"],
    ["Đ", "d"],
    ["Đơn vị", "donvi"],
    // One normalizer for every matcher: other scripts keep their letters.
    ["日本語 Name", "日本語name"],
    ["Тип", "тип"],
  ])("normalizes %s", (header, normalized) => {
    expect(normalizeImportHeader(header)).toBe(normalized)
  })
})
