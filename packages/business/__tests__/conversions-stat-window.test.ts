import { describe, expect, test, vi } from "vitest"
import { readStatWindow } from "../src/conversions/stat-window"

const window = (
  overrides: Partial<Parameters<typeof readStatWindow>[0]> = {},
) => ({
  from: "2026-12-01",
  to: "2026-12-05",
  todayLocal: "2026-12-05",
  timezone: "UTC",
  ...overrides,
})

const readers = () => ({
  days: vi.fn(async () => ["day"]),
  today: vi.fn(async () => ["live"]),
})

describe("readStatWindow", () => {
  test("the days before today come from the daily totals and today from the raw rows, never both", async () => {
    const read = readers()

    const rows = await readStatWindow(window(), read)

    expect(rows).toEqual(["day", "live"])
    expect(read.days).toHaveBeenCalledWith({
      since: "2026-12-01",
      until: "2026-12-04",
    })
    expect(read.today).toHaveBeenCalledWith({
      since: new Date("2026-12-05T00:00:00.000Z"),
      until: new Date("2026-12-05T23:59:59.999Z"),
    })
  })

  test("today is the workspace's day, not the UTC one", async () => {
    const read = readers()

    await readStatWindow(
      window({ timezone: "Asia/Ho_Chi_Minh", from: "2026-12-05" }),
      read,
    )

    expect(read.today).toHaveBeenCalledWith({
      since: new Date("2026-12-04T17:00:00.000Z"),
      until: new Date("2026-12-05T16:59:59.999Z"),
    })
  })

  test("a window that ends before today reads only the daily totals", async () => {
    const read = readers()

    const rows = await readStatWindow(window({ to: "2026-12-03" }), read)

    expect(rows).toEqual(["day"])
    expect(read.days).toHaveBeenCalledWith({
      since: "2026-12-01",
      until: "2026-12-03",
    })
    expect(read.today).not.toHaveBeenCalled()
  })

  test("a window that is only today reads only the raw rows", async () => {
    const read = readers()

    const rows = await readStatWindow(window({ from: "2026-12-05" }), read)

    expect(rows).toEqual(["live"])
    expect(read.days).not.toHaveBeenCalled()
  })
})
