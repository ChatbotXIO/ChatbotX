import { describe, expect, test } from "vitest"
import {
  coverageOf,
  eventMatchesField,
  loadedFloorOf,
  mergeHistory,
  networkWindowOf,
  withinLoadedWindow,
} from "../ads-network-history"

const event = (key: string, at: string) =>
  ({ eventKey: key, occurredAt: at }) as never
const change = (id: string, at: string) =>
  ({ id, createdAt: at, field: "status", target: "PAUSED" }) as never

describe("mergeHistory", () => {
  test("both lists as one, newest first", () => {
    const merged = mergeHistory(
      [event("e1", "2026-12-26T10:00:00.000Z")],
      [
        change("c1", "2026-12-26T11:00:00.000Z"),
        change("c2", "2026-12-26T09:00:00.000Z"),
      ],
    )
    expect(
      merged.map((entry) =>
        entry.source === "network" ? entry.event.eventKey : entry.change.id,
      ),
    ).toEqual(["c1", "e1", "c2"])
  })
})

describe("loadedFloorOf and withinLoadedWindow", () => {
  const entries = mergeHistory(
    [event("e1", "2026-12-26T10:00:00.000Z")],
    [
      change("c1", "2026-12-26T11:00:00.000Z"),
      change("c2", "2026-12-26T06:00:00.000Z"),
    ],
  )

  test("a list with more pages hides what is older than where it stopped", () => {
    const floor = loadedFloorOf([
      { hasMore: true, times: [Date.parse("2026-12-26T10:00:00.000Z")] },
      {
        hasMore: false,
        times: [
          Date.parse("2026-12-26T11:00:00.000Z"),
          Date.parse("2026-12-26T06:00:00.000Z"),
        ],
      },
    ])
    expect(floor).toBe(Date.parse("2026-12-26T10:00:00.000Z"))
    expect(withinLoadedWindow(entries, floor)).toHaveLength(2)
  })

  test("two lists with more: the newer stopping point wins", () => {
    expect(
      loadedFloorOf([
        { hasMore: true, times: [100, 50] },
        { hasMore: true, times: [80, 70] },
      ]),
    ).toBe(70)
  })

  test("nothing more to load: everything is shown", () => {
    const floor = loadedFloorOf([
      { hasMore: false, times: [1] },
      { hasMore: false, times: [] },
    ])
    expect(floor).toBeNull()
    expect(withinLoadedWindow(entries, floor)).toHaveLength(3)
  })
})

describe("coverageOf", () => {
  test("an earlier partial or unavailable page is never hidden by a later complete one", () => {
    expect(
      coverageOf([
        { state: "complete" },
        { state: "partial", reason: "tooManyChanges" },
        { state: "complete" },
      ]),
    ).toEqual({ state: "partial", reason: "tooManyChanges" })
    expect(
      coverageOf([
        { state: "partial", reason: "tooManyChanges" },
        { state: "unavailable", reason: "throttled" },
      ]),
    ).toMatchObject({ state: "unavailable" })
    // An earlier page that failed and was retried does not count any more.
    expect(
      coverageOf([
        { state: "unavailable", reason: "throttled" },
        { state: "complete" },
      ]),
    ).toEqual({ state: "complete" })
    expect(coverageOf([])).toBeNull()
  })
})

describe("eventMatchesField", () => {
  const kinds = (...list: string[]) => ({ kinds: list }) as never

  test("a field filter keeps the kinds that belong to it", () => {
    expect(eventMatchesField(kinds("budget"), "budget")).toBe(true)
    // A kind cannot tell a spend cap, a start or an end from the rest of its group: those filters show none.
    expect(eventMatchesField(kinds("budget"), "spendCap")).toBe(false)
    expect(eventMatchesField(kinds("schedule"), "endTime")).toBe(false)
    expect(eventMatchesField(kinds("schedule"), "startTime")).toBe(false)
    expect(eventMatchesField(kinds("status", "name"), "name")).toBe(true)
    expect(eventMatchesField(kinds("status"), "bidAmount")).toBe(false)
    expect(eventMatchesField(kinds("other"), "status")).toBe(false)
    expect(eventMatchesField(kinds("other"), "all")).toBe(true)
  })
})

describe("networkWindowOf", () => {
  const DAY = 24 * 60 * 60 * 1000
  const now = Date.parse("2026-12-27T12:00:00.000Z")

  test("by default the last 7 days", () => {
    expect(networkWindowOf({ fromIso: null, toIso: null, nowMs: now })).toEqual(
      {
        from: "2026-12-20T12:00:00.000Z",
        to: "2026-12-27T12:00:00.000Z",
      },
    )
  })

  test("an end in the future is counted from now", () => {
    expect(
      networkWindowOf({
        fromIso: null,
        toIso: "2027-01-30T00:00:00.000Z",
        nowMs: now,
      }),
    ).toEqual({
      from: "2026-12-20T12:00:00.000Z",
      to: "2026-12-27T12:00:00.000Z",
    })
  })

  test("never longer than 7 days; a later start wins", () => {
    expect(
      networkWindowOf({
        fromIso: "2026-12-01T00:00:00.000Z",
        toIso: "2026-12-10T00:00:00.000Z",
        nowMs: now,
      }),
    ).toEqual({
      from: new Date(
        Date.parse("2026-12-10T00:00:00.000Z") - 7 * DAY,
      ).toISOString(),
      to: "2026-12-10T00:00:00.000Z",
    })
    expect(
      networkWindowOf({
        fromIso: "2026-12-26T00:00:00.000Z",
        toIso: null,
        nowMs: now,
      }).from,
    ).toBe("2026-12-26T00:00:00.000Z")
  })
})
