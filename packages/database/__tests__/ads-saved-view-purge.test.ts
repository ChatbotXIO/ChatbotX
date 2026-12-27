import { describe, expect, test } from "vitest"
import { HEAVY_WORKSPACE_TABLES } from "../src/repositories/workspace-purge"

describe("ads saved view purge", () => {
  test("views have no count cap, so a workspace purge drains them in bounded batches", () => {
    expect(HEAVY_WORKSPACE_TABLES).toContain("AdsSavedView")
  })
})
