import { createLoader } from "nuqs/server"
import { expect, test } from "vitest"
import { metricValue } from "@/features/conversation-intelligence/components/report-labels"
import { intelligenceErrorKey } from "@/features/conversation-intelligence/lib/error-key"
import {
  reportParsers,
  reportWindow,
} from "@/features/conversation-intelligence/lib/report-search-params"

test("date inputs are inclusive workspace days and the API receives an exclusive DST boundary", () => {
  const { valid, from, to } = reportWindow(
    "2026-11-01",
    "2026-11-01",
    "America/New_York",
  )
  expect(valid).toBe(true)
  expect(to.getTime() - from.getTime()).toBe(25 * 3_600_000)
  expect(
    reportWindow("2026-01-01", "2026-03-31", "Asia/Ho_Chi_Minh").valid,
  ).toBe(true)
  for (const [start, end] of [
    ["2026-01-01", "2026-04-01"],
    ["2026-02-30", "2026-03-05"],
    ["bad", "bad"],
    ["2026-02-02", "2026-02-01"],
    ["2026-01-01", null],
  ] as const) {
    expect(reportWindow(start, end, "Asia/Ho_Chi_Minh").valid).toBe(false)
  }
  const local = reportWindow(
    null,
    null,
    "Asia/Ho_Chi_Minh",
    new Date("2026-12-28T18:00:00Z"),
  )
  expect(local.to.toISOString()).toBe("2026-12-29T17:00:00.000Z")
  // Ranges start at most two years before today, in the workspace timezone.
  const now = new Date("2026-12-28T18:00:00Z")
  expect(
    reportWindow("2024-12-29", "2025-01-05", "Asia/Ho_Chi_Minh", now).valid,
  ).toBe(true)
  expect(
    reportWindow("2024-12-28", "2025-01-05", "Asia/Ho_Chi_Minh", now).valid,
  ).toBe(false)
})
test("URL restores the shared filter, date range and tab", () => {
  const read = createLoader(reportParsers)
  expect(
    read(
      "?tab=business&from=2026-12-20&to=2026-12-21&inboxIds=11,12&channels=messenger",
    ),
  ).toEqual({
    tab: "business",
    from: "2026-12-20",
    to: "2026-12-21",
    inboxIds: ["11", "12"],
    channels: ["messenger"],
  })
  expect(read("?tab=bad").tab).toBe("outcomes")
})
test("zero carries a unit and unknown values never do", () => {
  const hours = (value: number) => `${value} giờ`
  expect(metricValue(0, "hours", String, hours)).toBe("0 giờ")
  expect(metricValue(0, "percent", String, hours)).toBe("0%")
  expect(metricValue(null, "percent", String, hours)).toBe("—")
  expect(metricValue(null, "hours", String, hours)).toBe("—")
  expect(intelligenceErrorKey({ status: 403 })).toBe("forbidden")
  expect(intelligenceErrorKey(new Error("network"))).toBe("error")
  expect(intelligenceErrorKey({ data: { reason: "reportLimit" } })).toBe(
    "reportLimit",
  )
})
