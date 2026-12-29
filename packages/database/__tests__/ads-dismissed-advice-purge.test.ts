import { describe, expect, test } from "vitest"
import { HEAVY_WORKSPACE_TABLES } from "../src/repositories/workspace-purge"

describe("ads dismissed advice purge", () => {
  test("hidden advice has no count cap, so a workspace purge drains it in bounded batches", () => {
    expect(HEAVY_WORKSPACE_TABLES).toContain("AdsDismissedAdvice")
  })
})
