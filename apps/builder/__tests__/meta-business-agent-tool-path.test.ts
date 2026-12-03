import { describe, expect, test } from "vitest"
import {
  draftToRequest,
  emptyToolDraft,
  normalizeToolPath,
  pathPlaceholders,
  validateToolDraft,
} from "@/features/meta-business-agent/lib/tool-draft"

describe("tool path", () => {
  test("a new draft has an empty path", () => {
    expect(emptyToolDraft().path).toBe("")
  })

  test.each([
    ["/get", "/get"],
    ["//get", "/get"],
    ["get", "/get"],
    ["  ///orders/{id} ", "/orders/{id}"],
    ["/", "/"],
    ["", ""],
    ["   ", ""],
  ])("normalizes %j to %j", (input, expected) => {
    expect(normalizeToolPath(input)).toBe(expected)
  })

  test("the saved request carries exactly one leading slash", () => {
    const draft = { ...emptyToolDraft(), path: "//get" }
    expect(draftToRequest(draft).path).toBe("/get")
  })

  test("an empty path is an issue; a typed one is not", () => {
    const base = { ...emptyToolDraft(), description: "d" }
    expect(
      validateToolDraft(base, { requireName: false }).map((i) => i.code),
    ).toContain("pathMustStartWithSlash")
    expect(
      validateToolDraft({ ...base, path: "get" }, { requireName: false }).map(
        (i) => i.code,
      ),
    ).not.toContain("pathMustStartWithSlash")
  })

  test("placeholder detection still reads the normalized path", () => {
    expect(pathPlaceholders(normalizeToolPath("//orders/{id}"))).toEqual(["id"])
  })
})
