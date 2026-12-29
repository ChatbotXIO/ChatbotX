import { adsLeadSignalReasons } from "@chatbotx.io/database/partials"
import { describe, expect, test } from "vitest"
import { SIGNAL_ADAPTERS } from "../src/ads-lead-signal/adapters"
import { SIGNAL_NETWORKS } from "../src/ads-lead-signal/catalog"
import { classifySignalFailure } from "../src/ads-lead-signal/error-table"
import { stageOfStatus, stagesUndoneBy } from "../src/ads-lead-signal/stages"

const NOT_AVAILABLE = /not available/

describe("lead signal stages", () => {
  test("only qualified and converted tell a network something", () => {
    expect(
      (["new", "inProgress", "qualified", "converted", "lost"] as const).map(
        stageOfStatus,
      ),
    ).toEqual([null, null, "qualified", "converted", null])
  })

  test("a move back or to lost takes back the stages above it, a move forward takes back none", () => {
    expect(stagesUndoneBy("inProgress")).toEqual(["qualified", "converted"])
    expect(stagesUndoneBy("qualified")).toEqual(["converted"])
    expect(stagesUndoneBy("converted")).toEqual([])
    expect(stagesUndoneBy("lost")).toEqual(["new", "qualified", "converted"])
  })
})

describe("lead signal failure classes", () => {
  test("every reason has a class for Google, and a limit or an outage is never permanent", () => {
    for (const reason of adsLeadSignalReasons) {
      expect(["temporary", "permanent", "skip"]).toContain(
        classifySignalFailure("google", reason),
      )
    }
    for (const reason of [
      "waitingForBudget",
      "temporaryError",
      "paused",
    ] as const) {
      expect(classifySignalFailure("google", reason)).toBe("temporary")
    }
    for (const reason of [
      "needsReconnect",
      "accountChanged",
      "actionUnavailable",
      "consentInvalid",
      "rejected",
    ] as const) {
      expect(classifySignalFailure("google", reason)).toBe("permanent")
    }
    for (const reason of [
      "noClickId",
      "tooOld",
      "erased",
      "testLead",
    ] as const) {
      expect(classifySignalFailure("google", reason)).toBe("skip")
    }
  })

  test("a network that sends nothing yet never invents a permanent failure", () => {
    for (const network of ["meta", "tiktok", "unknown"]) {
      for (const reason of adsLeadSignalReasons) {
        expect(classifySignalFailure(network, reason)).toBe("temporary")
      }
    }
  })
})

describe("lead signal adapters", () => {
  test("Google is live; Meta and TikTok say what they need and are never called", () => {
    expect(SIGNAL_NETWORKS.google?.availability).toEqual({ available: true })
    expect(SIGNAL_NETWORKS.meta?.availability).toEqual({
      available: false,
      needs: "crmDataset",
    })
    expect(SIGNAL_NETWORKS.tiktok?.availability).toEqual({
      available: false,
      needs: "leadManagementScope",
    })
    expect(() =>
      SIGNAL_ADAPTERS.meta?.handoff({} as never, {} as never),
    ).toThrow(NOT_AVAILABLE)
  })
})
