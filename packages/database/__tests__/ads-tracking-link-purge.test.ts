import { describe, expect, test } from "vitest"
import { HEAVY_WORKSPACE_TABLES } from "../src/repositories/workspace-purge"

const heavyPosition = (table: string): number =>
  (HEAVY_WORKSPACE_TABLES as readonly string[]).indexOf(table)

describe("ads tracking link purge", () => {
  test("cost entries drain in bounded batches before the links they cascade from", () => {
    const costs = heavyPosition("AdsCostEntry")
    const links = heavyPosition("AdsTrackingLink")

    expect(costs).toBeGreaterThanOrEqual(0)
    expect(links).toBeGreaterThan(costs)
  })
})
