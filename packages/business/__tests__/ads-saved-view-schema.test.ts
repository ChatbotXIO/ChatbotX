import { describe, expect, test } from "vitest"
import { statusFilterOfChoice } from "../src/ads-campaign-tree/schema"
import {
  savedViewConfigSchema,
  saveViewInputSchema,
} from "../src/ads-saved-view/schema"

describe("what a status choice asks the list for", () => {
  test.each([
    [undefined, { status: "any", presence: "notDeleted" }],
    ["paused", { status: "paused", presence: "notDeleted" }],
    ["unlisted", { status: "any", presence: "unlisted" }],
    ["deleted", { status: "deleted", presence: "all" }],
  ] as const)("%s", (choice, expected) => {
    expect(statusFilterOfChoice(choice)).toEqual(expected)
  })
})

describe("a saved view's config on write", () => {
  test("fills the defaults a client leaves out", () => {
    expect(savedViewConfigSchema.parse({})).toEqual({
      level: "campaign",
      sort: "name",
      direction: "asc",
    })
  })

  test("refuses a value the tab does not know, an empty column list and a search that is too long", () => {
    for (const config of [
      { status: "retired" },
      { sort: "spendRank" },
      { columns: [] },
      { columns: ["budget", "legacy"] },
      { q: "x".repeat(101) },
    ]) {
      expect(savedViewConfigSchema.safeParse(config).success).toBe(false)
    }
  })
})

describe("saving a view", () => {
  test("a name is trimmed and cannot be blank or longer than 80 characters", () => {
    const parse = (name: string) =>
      saveViewInputSchema.safeParse({ name, visibility: "shared" })

    expect(parse("  Active  ")).toMatchObject({
      success: true,
      data: { name: "Active" },
    })
    expect(parse("   ").success).toBe(false)
    expect(parse("x".repeat(81)).success).toBe(false)
  })
})
