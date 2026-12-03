import { describe, expect, test } from "vitest"
import {
  CONTACT_ID_OPERATOR_SHAPES,
  EXACT_MATCH_OPERATOR_SHAPES,
  isExactMatchOperator,
  operatorsOfShapes,
  stringValues,
  valueShapeOf,
} from "../src/contact-filter-value-format"

describe("exact-match operator shapes", () => {
  test("lists a map's operators in the order the map gives them", () => {
    expect(operatorsOfShapes({ in: "list", eq: "scalar" })).toEqual([
      "in",
      "eq",
    ])
    expect(operatorsOfShapes({})).toEqual([])
  })

  test("tells exact-match operators from others", () => {
    expect(isExactMatchOperator("notIn")).toBe(true)
    expect(isExactMatchOperator("contains")).toBe(false)
    expect(isExactMatchOperator("toString")).toBe(false)
  })

  test("gives the value shape of an allowed operator and nothing for others", () => {
    expect(valueShapeOf(EXACT_MATCH_OPERATOR_SHAPES, "eq")).toBe("scalar")
    expect(valueShapeOf(EXACT_MATCH_OPERATOR_SHAPES, "notIn")).toBe("list")
    expect(valueShapeOf(EXACT_MATCH_OPERATOR_SHAPES, "isEmpty")).toBe("none")
    expect(valueShapeOf(CONTACT_ID_OPERATOR_SHAPES, "isEmpty")).toBeUndefined()
    expect(
      valueShapeOf(EXACT_MATCH_OPERATOR_SHAPES, "toString"),
    ).toBeUndefined()
  })
})

describe("stringValues", () => {
  test("reads a scalar string, a list of strings, or nothing", () => {
    expect(stringValues("scalar", "a")).toEqual(["a"])
    expect(stringValues("list", ["a", "b"])).toEqual(["a", "b"])
    expect(stringValues("none", undefined)).toEqual([])
  })

  test("rejects a value of the wrong shape", () => {
    expect(stringValues("scalar", ["a"])).toBeUndefined()
    expect(stringValues("scalar", undefined)).toBeUndefined()
    expect(stringValues("list", "a")).toBeUndefined()
    expect(stringValues("list", ["a", 1])).toBeUndefined()
  })
})
