import { describe, expect, test } from "vitest"
import { reviewProviderOf } from "../src/partials/review"

describe("reviewProviderOf", () => {
  test("a channel with reviews gives its provider", () => {
    expect(reviewProviderOf("messenger")).toBe("facebook")
  })

  test("a channel without reviews gives undefined", () => {
    expect(reviewProviderOf("instagram")).toBeUndefined()
  })

  test("an unknown string gives undefined and does not throw", () => {
    expect(reviewProviderOf("not-a-channel")).toBeUndefined()
    expect(reviewProviderOf("")).toBeUndefined()
    expect(reviewProviderOf("toString")).toBeUndefined()
  })
})
