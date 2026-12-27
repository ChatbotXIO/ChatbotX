import { describe, expect, test } from "vitest"
import {
  historyFieldKeyOf,
  historyNoteKeyOf,
  historyOutcomeOf,
  historyValueKindOf,
  statusWordOf,
} from "../ads-change-history"

describe("how a history row reads", () => {
  test("a pending send is being checked; every other unknown is final and says so", () => {
    expect(
      historyOutcomeOf({
        state: "unknown",
        code: "sendAttempted",
        effectiveAt: null,
      }),
    ).toEqual({ kind: "checking" })
    for (const code of ["readBackFailed", "writeUnconfirmed", null]) {
      expect(
        historyOutcomeOf({ state: "unknown", code, effectiveAt: null }),
      ).toEqual({ kind: "unconfirmed" })
    }
  })

  test("a refusal reads as its reason, never as the vendor's code", () => {
    expect(
      historyOutcomeOf({ state: "rejected", code: "stale", effectiveAt: null }),
    ).toEqual({ kind: "rejected", reasonKey: "ads.entityChange.code.stale" })
    expect(
      historyOutcomeOf({ state: "rejected", code: "9999", effectiveAt: null }),
    ).toEqual({
      kind: "rejected",
      reasonKey: "ads.entityChange.code.providerRejected",
    })
  })

  test("applied and accepted keep their words", () => {
    expect(
      historyOutcomeOf({ state: "applied", code: null, effectiveAt: null }),
    ).toEqual({ kind: "applied" })
    expect(
      historyOutcomeOf({
        state: "accepted",
        code: null,
        effectiveAt: "2026-12-30T00:00:00Z",
      }),
    ).toEqual({ kind: "accepted", effectiveAt: "2026-12-30T00:00:00Z" })
  })

  test("both budget kinds have their own label and an unknown field a plain one", () => {
    expect(historyFieldKeyOf("dailyBudget")).toBe(
      "ads.history.field.dailyBudget",
    )
    expect(historyFieldKeyOf("lifetimeBudget")).toBe(
      "ads.history.field.lifetimeBudget",
    )
    expect(historyFieldKeyOf("somethingNew")).toBe("ads.history.field.other")
  })

  test("values: none for no cap or no end, times, money and status words", () => {
    expect(historyValueKindOf("spendCap", "none")).toBe("none")
    expect(historyValueKindOf("endTime", "none")).toBe("none")
    expect(historyValueKindOf("name", "none")).toBe("text")
    expect(historyValueKindOf("startTime", "2026-12-30T00:00:00Z")).toBe("time")
    expect(historyValueKindOf("bidAmount", "2.00")).toBe("money")
    expect(historyValueKindOf("status", "ACTIVE")).toBe("status")
    expect(statusWordOf("ENABLED")).toBe("active")
    expect(statusWordOf("paused")).toBe("paused")
    expect(statusWordOf("DISABLE")).toBe("paused")
    expect(statusWordOf("WEIRD")).toBeNull()
  })

  test("only the codes that explain an applied row have a note", () => {
    expect(historyNoteKeyOf("alreadyAtTarget")).toBe(
      "ads.history.note.alreadyAtTarget",
    )
    expect(historyNoteKeyOf("recovered")).toBe("ads.history.note.found")
    expect(historyNoteKeyOf(null)).toBeNull()
  })
})
