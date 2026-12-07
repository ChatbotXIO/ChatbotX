import { describe, expect, test } from "vitest"
import { importBlockerFor } from "@/features/conversions/lib/import-blockers"
import {
  mappingIssue,
  withColumn,
} from "@/features/conversions/lib/import-mapping"
import {
  hasReasonCounts,
  importOutcome,
} from "@/features/conversions/lib/import-progress"

describe("import mapping", () => {
  test("a file needs a customer column, a time and an event", () => {
    expect(mappingIssue({}, "")).toBe("customer")
    expect(mappingIssue({ phone: "Phone" }, "")).toBe("time")
    expect(mappingIssue({ phone: "Phone", eventTime: "Date" }, "")).toBe(
      "event",
    )
    expect(
      mappingIssue({ phone: "Phone", eventTime: "Date" }, "purchase"),
    ).toBe(null)
  })

  test("a store order number stands in for the time", () => {
    expect(
      mappingIssue({ email: "E", orderNumber: "No", eventName: "Ev" }, ""),
    ).toBeNull()
  })

  test("a column is set and cleared without touching the others", () => {
    const map = withColumn({ phone: "P" }, "email", "E")
    expect(map).toEqual({ phone: "P", email: "E" })
    expect(withColumn(map, "phone", null)).toEqual({ email: "E" })
  })
})

describe("import outcome", () => {
  test("sent, skipped and failed rows are told apart", () => {
    expect(
      importOutcome({
        matched: 3,
        offline: 2,
        duplicate: 4,
        expired: 1,
        invalid: 5,
        orderNotFound: 1,
      }),
    ).toEqual({ sent: 5, skipped: 5, failed: 6 })
  })

  test("a run that has not counted anything yet has no reasons", () => {
    expect(hasReasonCounts({})).toBe(false)
    expect(hasReasonCounts({ matched: 1 })).toBe(true)
  })
})

describe("import blockers", () => {
  const running = (destinationKey: string, dryRun = false) => ({
    status: "processing" as const,
    destinationKey,
    dryRun,
  })

  test("one real import per destination", () => {
    expect(importBlockerFor([running("a")], "a")).toBe("destinationBusy")
    expect(importBlockerFor([running("a")], "b")).toBeNull()
  })

  test("a preview does not take the destination's slot", () => {
    expect(importBlockerFor([running("a", true)], "a")).toBeNull()
  })

  test("three running imports block the workspace", () => {
    expect(
      importBlockerFor([running("a"), running("b"), running("c")], "d"),
    ).toBe("workspaceBusy")
  })

  test("an import that ended blocks nothing", () => {
    expect(
      importBlockerFor(
        [{ status: "completed", destinationKey: "a", dryRun: false }],
        "a",
      ),
    ).toBeNull()
  })
})
