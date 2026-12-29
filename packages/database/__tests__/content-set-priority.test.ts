import { describe, expect, test } from "vitest"
import {
  type ContentSet,
  contentSetSchema,
  MAX_CONTENT_SET_VALUE_LENGTH,
  pickContentSet,
  resolveContentSetValues,
} from "../src/partials/integration-messenger"

const set = (
  name: string,
  params: Record<string, string>,
  isDefault = false,
): ContentSet => ({ name, params, isDefault })

const sets = [
  set("Mặc định", { "body.1": "Chào", "body.2": "#1" }, true),
  set("Tết", { "body.1": "Chúc mừng" }),
  set("Trung thu", { "body.1": "Rằm", "body.2": "Đèn" }),
]

describe("the content set a broadcast uses", () => {
  test("the named set wins, ignoring case", () => {
    expect(pickContentSet(sets, "TẾT")?.name).toBe("Tết")
  })

  test("a set the template lacks, or none named, gives its default set, else none", () => {
    expect(pickContentSet(sets, "Không có")?.name).toBe("Mặc định")
    expect(pickContentSet(sets)?.name).toBe("Mặc định")
    expect(pickContentSet([set("Tết", {})], "Không có")).toBeNull()
    expect(pickContentSet(null, "Tết")).toBeNull()
  })

  test("the default set fills the keys the named set lacks", () => {
    expect(resolveContentSetValues(sets, "Tết")).toEqual({
      "body.1": "Chúc mừng",
      "body.2": "#1",
    })
    expect(resolveContentSetValues(sets, "Trung thu")).toEqual({
      "body.1": "Rằm",
      "body.2": "Đèn",
    })
  })
})

describe("contentSetSchema", () => {
  test("a value longer than a template body allows is refused", () => {
    const withValue = (value: string) =>
      contentSetSchema.safeParse(set("Tết", { "body.1": value }, true))

    expect(withValue("x".repeat(MAX_CONTENT_SET_VALUE_LENGTH)).success).toBe(
      true,
    )
    expect(
      withValue("x".repeat(MAX_CONTENT_SET_VALUE_LENGTH + 1)).success,
    ).toBe(false)
  })
})
