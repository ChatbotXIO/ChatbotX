import { describe, expect, test } from "vitest"
import {
  buildChangeWindow,
  CHANGE_STATUS_LAG_MS,
  CHANGE_WINDOW_OVERLAP_MS,
  isWindowTooOld,
  splitChangeWindow,
  toLocalChangeWindow,
} from "../src/ads-sync/change-feed/change-window"

const utc = (text: string) => new Date(text)

describe("the window of a poll", () => {
  test("starts before the last completed window and ends before the 3-minute lag, on whole seconds", () => {
    const window = buildChangeWindow({
      completedThrough: utc("2026-12-01T10:00:00.400Z"),
      now: utc("2026-12-01T10:20:30.900Z"),
    })
    expect(window.from.toISOString()).toBe("2026-12-01T09:55:00.000Z")
    expect(window.to.toISOString()).toBe("2026-12-01T10:17:30.000Z")
    expect(CHANGE_WINDOW_OVERLAP_MS).toBeGreaterThanOrEqual(
      CHANGE_STATUS_LAG_MS,
    )
  })

  test("a watermark older than 80 days is not polled", () => {
    const now = utc("2026-12-01T10:00:00Z")
    const old = buildChangeWindow({
      completedThrough: utc("2026-09-01T10:00:00Z"),
      now,
    })
    expect(isWindowTooOld(old, now)).toBe(true)
    expect(
      isWindowTooOld(
        buildChangeWindow({
          completedThrough: utc("2026-11-30T10:00:00Z"),
          now,
        }),
        now,
      ),
    ).toBe(false)
  })
})

describe("splitting a full window", () => {
  test("two halves meet at a whole second, nothing lost or counted twice", () => {
    const window = {
      from: utc("2026-12-01T10:00:00Z"),
      to: utc("2026-12-01T10:00:09Z"),
    }
    const halves = splitChangeWindow(window)
    expect(halves?.[0].from).toEqual(window.from)
    expect(halves?.[0].to).toEqual(halves?.[1].from)
    expect(halves?.[1].to).toEqual(window.to)
    expect(halves?.[0].to.getTime() % 1000).toBe(0)
  })

  test("a window shorter than two seconds is not cut: it is reconciled instead", () => {
    expect(
      splitChangeWindow({
        from: utc("2026-12-01T10:00:00Z"),
        to: utc("2026-12-01T10:00:01Z"),
      }),
    ).toBeNull()
  })
})

describe("account-local filter text", () => {
  test("converts both ends to the account time zone", () => {
    expect(
      toLocalChangeWindow(
        { from: utc("2026-12-01T10:00:00Z"), to: utc("2026-12-01T10:30:00Z") },
        "Asia/Ho_Chi_Minh",
      ),
    ).toEqual({ from: "2026-12-01 17:00:00", to: "2026-12-01 17:30:00" })
  })

  test("an unknown time zone cannot be asked", () => {
    expect(
      toLocalChangeWindow(
        { from: utc("2026-12-01T10:00:00Z"), to: utc("2026-12-01T10:30:00Z") },
        "Not/AZone",
      ),
    ).toBeNull()
  })

  const localOf = (instant: Date, timeZone: string) =>
    new Intl.DateTimeFormat("sv-SE", {
      timeZone,
      dateStyle: "short",
      timeStyle: "medium",
    }).format(instant)

  test.each([
    ["America/New_York", "2026-11-01T04:30:00Z", "2026-11-01T07:30:00Z"],
    ["America/New_York", "2026-11-01T05:55:00Z", "2026-11-01T06:05:00Z"],
    ["America/New_York", "2026-03-08T06:30:00Z", "2026-03-08T08:30:00Z"],
    ["Europe/London", "2026-10-25T00:30:00Z", "2026-10-25T02:30:00Z"],
    ["Australia/Lord_Howe", "2026-04-04T14:00:00Z", "2026-04-04T16:00:00Z"],
  ])("across a daylight-saving change in %s the filter covers the local time of every instant in the window (%s to %s)", (timeZone, from, to) => {
    const window = { from: utc(from), to: utc(to) }
    const local = toLocalChangeWindow(window, timeZone)
    expect(local).not.toBeNull()
    for (
      let ms = window.from.getTime();
      ms < window.to.getTime();
      ms += 60_000
    ) {
      const text = localOf(new Date(ms), timeZone)
      expect(text >= (local?.from as string)).toBe(true)
      expect(text < (local?.to as string)).toBe(true)
    }
  })
})
