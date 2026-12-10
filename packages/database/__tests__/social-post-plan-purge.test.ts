import { describe, expect, test } from "vitest"
import { HEAVY_WORKSPACE_TABLES } from "../src/repositories/workspace-purge"

const position = (table: string): number =>
  (HEAVY_WORKSPACE_TABLES as readonly string[]).indexOf(table)

describe("AI plan purge order", () => {
  test("plan lines drain before their plan, and both before the posts the lines point at", () => {
    const items = position("SocialPostPlanItem")

    expect(items).toBeGreaterThanOrEqual(0)
    expect(position("SocialPostPlan")).toBeGreaterThan(items)
    expect(position("SocialPost")).toBeGreaterThan(position("SocialPostPlan"))
  })
})
