import { describe, expect, test } from "vitest"
import {
  HEAVY_WORKSPACE_TABLES,
  NO_FK_WORKSPACE_TABLES,
} from "../src/repositories/workspace-purge"

const heavyPosition = (table: string): number =>
  (HEAVY_WORKSPACE_TABLES as readonly string[]).indexOf(table)

describe("ads lead purge", () => {
  test("the children of a lead drain in bounded batches before the leads they cascade from", () => {
    const leads = heavyPosition("FacebookLeadAdsLead")

    expect(leads).toBeGreaterThanOrEqual(0)
    for (const child of [
      "AdsLeadMappingOp",
      "AdsLeadEvent",
      "AdsLeadStatusChange",
      "AdsLeadSignal",
    ]) {
      expect(heavyPosition(child), child).toBeGreaterThanOrEqual(0)
      expect(heavyPosition(child), child).toBeLessThan(leads)
    }
  })

  test("every other workspace table of the lead engine is drained, not left to the final cascade", () => {
    for (const table of [
      "AdsLeadRequest",
      "AdsLeadSignalDestination",
      "AdsLeadSyncState",
      "AdsLeadTestIntent",
      "AdsLeadExport",
    ]) {
      expect(heavyPosition(table), table).toBeGreaterThanOrEqual(0)
    }
  })

  test("identities and tombstones drain after the leads, because deleting a lead writes an identity", () => {
    const afterHeavyStage = NO_FK_WORKSPACE_TABLES.filter(
      ({ stage }) => stage === "ctid",
    ).map(({ table }) => table as string)

    expect(afterHeavyStage).toContain("AdsLeadIdentity")
    expect(afterHeavyStage).toContain("AdsLeadErasure")
    expect(heavyPosition("AdsLeadIdentity")).toBe(-1)
    expect(heavyPosition("AdsLeadErasure")).toBe(-1)
  })

  test("the singleton rollout tables belong to no workspace and are never purged", () => {
    const registered = new Set<string>([
      ...HEAVY_WORKSPACE_TABLES,
      ...NO_FK_WORKSPACE_TABLES.map(({ table }) => table),
    ])

    expect(registered.has("AdsLeadRollout")).toBe(false)
    expect(registered.has("AdsLeadRolloutNode")).toBe(false)
  })
})
