import { describe, expect, test } from "vitest"
import {
  HEAVY_WORKSPACE_TABLES,
  NO_FK_WORKSPACE_TABLES,
  PARTITIONED_WORKSPACE_TABLES,
  WORKSPACE_ANALYTICS_HYPERTABLES,
} from "../src/repositories/workspace-purge"

const heavy: readonly string[] = HEAVY_WORKSPACE_TABLES

describe("conversion history workspace purge registration", () => {
  test("MetaCapiEvent drains in the heavy stage while Import is left to the final cascade", () => {
    // MetaCapiEvent.importId is SET NULL: the events must be gone before the
    // Import rows are deleted, or every import delete updates its events.
    expect(heavy).toContain("MetaCapiEvent")
    expect(heavy).not.toContain("Import")
  })

  // Not generic: a few older tables (e.g. ContactActiveHourly) are registered in
  // two stages on purpose, so uniqueness is pinned for the conversion tables only.
  test("no conversion table is registered twice", () => {
    const registered = [
      ...HEAVY_WORKSPACE_TABLES,
      ...PARTITIONED_WORKSPACE_TABLES.map(({ table }) => table),
      ...WORKSPACE_ANALYTICS_HYPERTABLES,
      ...NO_FK_WORKSPACE_TABLES.map(({ table }) => table),
    ].filter((table) => table.startsWith("Conversion"))

    expect(new Set(registered).size).toBe(registered.length)
  })
})
