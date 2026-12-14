import { describe, expect, it } from "vitest"
import { metaTimestampToDate } from "../src/meta-timestamp"

const NOW = new Date("2026-01-01T00:00:00.900Z")
// 2025-08-20T13:00:00.750Z
const TS_MS = 1_755_694_800_750

describe("metaTimestampToDate", () => {
  it("reads milliseconds as they are", () => {
    expect(metaTimestampToDate(TS_MS, NOW)).toEqual(new Date(TS_MS))
  })

  it("reads Unix seconds as the same instant, never as 1970", () => {
    expect(metaTimestampToDate(1_755_694_800, NOW)).toEqual(
      new Date(1_755_694_800_000),
    )
  })

  it("switches unit exactly at the threshold", () => {
    expect(metaTimestampToDate(99_999_999_999, NOW).getTime()).toBe(
      99_999_999_999_000,
    )
    expect(metaTimestampToDate(100_000_000_000, NOW).getTime()).toBe(
      100_000_000_000,
    )
  })

  it("reads numeric strings in either unit", () => {
    expect(metaTimestampToDate(String(TS_MS), NOW)).toEqual(new Date(TS_MS))
    expect(metaTimestampToDate("1755694800", NOW)).toEqual(
      new Date(1_755_694_800_000),
    )
  })

  it.each([
    undefined,
    null,
    "",
    "abc",
    0,
    -5,
    Number.NaN,
    {},
  ])("falls back to now for %s", (value) => {
    expect(metaTimestampToDate(value, NOW)).toBe(NOW)
  })
})
