import { describe, expect, test } from "vitest"
import {
  anchoredPeriod,
  calcEndOfDayTtl,
  eventUsageMonth,
  isUsageResetDue,
  ledgerMonths,
  ledgerWindows,
  nextUsageReset,
  secondsUntilEndOfHour,
  truncateHourInTimezone,
  type UsageAccount,
  usageMonth,
  workspaceMacCacheKey,
} from "../src/lib/mac-period"

const iso = (d: Date) => d.toISOString()

describe("anchoredPeriod", () => {
  test("event in the creation month returns period 0 anchored at createdAt", () => {
    const createdAt = new Date("2026-01-15T12:30:45.000Z")
    const { start, end } = anchoredPeriod(
      new Date("2026-01-20T08:00:00.000Z"),
      createdAt,
    )
    // seconds truncated to the minute
    expect(iso(start)).toBe("2026-01-15T12:30:00.000Z")
    expect(iso(end)).toBe("2026-02-15T12:30:00.000Z")
  })

  test("event before the anchor day still falls in the previous period", () => {
    const createdAt = new Date("2026-01-15T12:30:00.000Z")
    const { start, end } = anchoredPeriod(
      new Date("2026-02-10T00:00:00.000Z"),
      createdAt,
    )
    expect(iso(start)).toBe("2026-01-15T12:30:00.000Z")
    expect(iso(end)).toBe("2026-02-15T12:30:00.000Z")
  })

  test("clamps the day for short months (Jan 31 -> Feb 28)", () => {
    const createdAt = new Date("2026-01-31T12:30:00.000Z")
    // Feb 5 is still inside period 0: Jan 31 -> Feb 28
    const { start, end } = anchoredPeriod(
      new Date("2026-02-05T00:00:00.000Z"),
      createdAt,
    )
    expect(iso(start)).toBe("2026-01-31T12:30:00.000Z")
    expect(iso(end)).toBe("2026-02-28T12:30:00.000Z")
  })

  test("next period after a clamped boundary anchors back to the 31st", () => {
    const createdAt = new Date("2026-01-31T12:30:00.000Z")
    // Mar 1 is in period 1: Feb 28 -> Mar 31
    const { start, end } = anchoredPeriod(
      new Date("2026-03-01T00:00:00.000Z"),
      createdAt,
    )
    expect(iso(start)).toBe("2026-02-28T12:30:00.000Z")
    expect(iso(end)).toBe("2026-03-31T12:30:00.000Z")
  })

  test("event exactly on a period boundary belongs to the next period", () => {
    const createdAt = new Date("2026-01-31T12:30:00.000Z")
    const { start, end } = anchoredPeriod(
      new Date("2026-03-31T12:30:00.000Z"),
      createdAt,
    )
    expect(iso(start)).toBe("2026-03-31T12:30:00.000Z")
    expect(iso(end)).toBe("2026-04-30T12:30:00.000Z")
  })

  test("handles leap-year February (created Jan 31 2024)", () => {
    const createdAt = new Date("2024-01-31T00:00:00.000Z")
    const { start, end } = anchoredPeriod(
      new Date("2024-02-15T00:00:00.000Z"),
      createdAt,
    )
    expect(iso(start)).toBe("2024-01-31T00:00:00.000Z")
    expect(iso(end)).toBe("2024-02-29T00:00:00.000Z")
  })

  test("periods are stable across year boundaries", () => {
    const createdAt = new Date("2025-12-20T09:00:00.000Z")
    const { start, end } = anchoredPeriod(
      new Date("2026-01-10T00:00:00.000Z"),
      createdAt,
    )
    expect(iso(start)).toBe("2025-12-20T09:00:00.000Z")
    expect(iso(end)).toBe("2026-01-20T09:00:00.000Z")
  })

  test("an event many months ahead skips forward to the right period", () => {
    const createdAt = new Date("2026-01-10T09:00:00.000Z")
    // ~7 months later — period 7: Aug 10 -> Sep 10.
    const { start, end } = anchoredPeriod(
      new Date("2026-08-25T00:00:00.000Z"),
      createdAt,
    )
    expect(iso(start)).toBe("2026-08-10T09:00:00.000Z")
    expect(iso(end)).toBe("2026-09-10T09:00:00.000Z")
  })

  test("the period window is half-open: start is inclusive", () => {
    const createdAt = new Date("2026-01-10T09:00:00.000Z")
    // Event exactly on the anchor — belongs to period 0, not period -1.
    const { start, end } = anchoredPeriod(createdAt, createdAt)
    expect(iso(start)).toBe("2026-01-10T09:00:00.000Z")
    expect(iso(end)).toBe("2026-02-10T09:00:00.000Z")
  })
})

describe("truncateHourInTimezone", () => {
  test("drops minutes and seconds to the start of the UTC hour", () => {
    const truncated = truncateHourInTimezone(
      new Date("2026-05-01T10:47:23.500Z"),
      "UTC",
    )
    expect(truncated.toISOString()).toBe("2026-05-01T10:00:00.000Z")
  })
})

describe("calcEndOfDayTtl", () => {
  test("returns a positive second count not exceeding a full day", () => {
    const ttl = calcEndOfDayTtl("UTC")
    expect(ttl).toBeGreaterThanOrEqual(60)
    expect(ttl).toBeLessThanOrEqual(24 * 60 * 60)
  })
})

describe("secondsUntilEndOfHour", () => {
  test("returns the remaining seconds in the current UTC hour", () => {
    expect(secondsUntilEndOfHour(new Date("2026-05-01T10:00:00.000Z"))).toBe(
      3600,
    )
    expect(secondsUntilEndOfHour(new Date("2026-05-01T10:59:59.000Z"))).toBe(1)
  })
})

describe("cache key builders", () => {
  test("workspaceMacCacheKey namespaces by workspace id", () => {
    expect(workspaceMacCacheKey("ws-1")).toBe("mac:count:ws:ws-1")
  })
})

describe("usageMonth", () => {
  const createdAt = new Date("2025-03-07T09:00:00.000Z")
  const month = (
    now: string,
    periodStart: string | null,
    periodEnd: string | null,
  ) => {
    const { start, end } = usageMonth(new Date(now), {
      periodStart: periodStart ? new Date(periodStart) : null,
      periodEnd: periodEnd ? new Date(periodEnd) : null,
      createdAt,
    })
    return [iso(start), iso(end)]
  }

  test.each([
    ["2026-02-28T10:00:00.000Z", "2026-03-31T10:00:00.000Z"],
    ["2026-04-30T10:00:00.000Z", "2026-05-31T10:00:00.000Z"],
    ["2026-01-31T10:00:00.000Z", "2026-02-28T10:00:00.000Z"],
  ])("keeps a running day 29-31 billing cycle whole (%s)", (start, end) => {
    const lastDay = new Date(new Date(end).getTime() - 1000).toISOString()
    expect(month(lastDay, start, end)).toEqual([start, end])
  })

  test("truncates a billing period start to the minute, like the ledger", () => {
    expect(
      month(
        "2026-06-10T00:00:00.000Z",
        "2026-06-01T10:00:30.500Z",
        "2026-07-01T10:00:30.500Z",
      )[0],
    ).toBe("2026-06-01T10:00:00.000Z")
  })

  test("splits a yearly period into months anchored on its start", () => {
    expect(
      month(
        "2026-05-20T00:00:00.000Z",
        "2026-01-31T10:00:00.000Z",
        "2027-01-31T10:00:00.000Z",
      ),
    ).toEqual(["2026-04-30T10:00:00.000Z", "2026-05-31T10:00:00.000Z"])
  })

  test("anchors a lifetime plan on its start", () => {
    expect(
      month("2026-05-20T00:00:00.000Z", "2026-01-15T10:00:00.000Z", null),
    ).toEqual(["2026-05-15T10:00:00.000Z", "2026-06-15T10:00:00.000Z"])
  })

  test("anchors an ended monthly period on its end, where the next one starts", () => {
    expect(
      month(
        "2026-03-31T11:00:00.000Z",
        "2026-02-28T10:00:00.000Z",
        "2026-03-31T10:00:00.000Z",
      ),
    ).toEqual(["2026-03-31T10:00:00.000Z", "2026-04-30T10:00:00.000Z"])
  })

  test("keeps the start anchor once a yearly period has ended", () => {
    expect(
      month(
        "2027-05-20T00:00:00.000Z",
        "2026-01-15T10:00:00.000Z",
        "2027-01-15T10:00:00.000Z",
      ),
    ).toEqual(["2027-05-15T10:00:00.000Z", "2027-06-15T10:00:00.000Z"])
  })

  test("anchors an owner without a period (Free, expired) on sign-up", () => {
    expect(month("2026-05-20T00:00:00.000Z", null, null)).toEqual([
      "2026-05-07T09:00:00.000Z",
      "2026-06-07T09:00:00.000Z",
    ])
  })
})

describe("isUsageResetDue", () => {
  const due = (
    now: string,
    monthStart: string,
    stamp: string,
    periodStart: string | null = null,
  ) =>
    isUsageResetDue({
      now: new Date(now),
      monthStart: new Date(monthStart),
      stamp: new Date(stamp),
      periodStart: periodStart ? new Date(periodStart) : null,
    })
  const JAN = "2026-01-01T00:00:00Z"
  const SWITCH = "2026-01-10T00:00:00Z"

  test("is due when the next month starts", () => {
    const feb = "2026-02-01T00:00:00Z"
    expect(due(feb, feb, JAN)).toBe(true)
  })

  test("is not due within the stamped month", () => {
    expect(due("2026-01-20T00:00:00Z", JAN, JAN)).toBe(false)
  })

  test("is never due for a month that started before the stamp", () => {
    expect(due("2026-03-20T00:00:00Z", JAN, SWITCH, JAN)).toBe(false)
  })

  test("is due at once for a new billing period", () => {
    expect(due(SWITCH, SWITCH, JAN, SWITCH)).toBe(true)
  })

  test("waits a month past the stamp without a billing period", () => {
    expect(due("2026-01-31T23:59:00Z", SWITCH, JAN)).toBe(false)
    expect(due("2026-02-01T00:00:00Z", SWITCH, JAN)).toBe(true)
  })

  test("waits a month past the stamp after a fall back to an older grant", () => {
    const grant = "2026-01-10T00:00:00Z"
    const stamp = "2026-06-01T00:00:00Z"
    const monthStart = "2026-06-10T00:00:00Z"
    expect(due("2026-06-20T00:00:00Z", monthStart, stamp, grant)).toBe(false)
    expect(due("2026-07-01T00:00:00Z", monthStart, stamp, grant)).toBe(true)
  })

  test("is due on the clamped day of a day-31 anchor", () => {
    const feb = "2026-02-28T00:00:00Z"
    const mar = "2026-03-31T00:00:00Z"
    expect(due(feb, feb, "2026-01-31T00:00:00Z")).toBe(true)
    expect(due(mar, mar, feb)).toBe(true)
  })

  test("ignores the seconds of a stamp written before minute truncation", () => {
    expect(
      due(
        "2026-01-20T00:00:00Z",
        "2026-01-01T10:00:00Z",
        "2026-01-01T10:00:30Z",
        "2026-01-01T10:00:30Z",
      ),
    ).toBe(false)
  })
})

const account = (
  periodStart: string | null,
  periodEnd: string | null,
  usageStart: string | null,
): UsageAccount => ({
  periodStart: periodStart ? new Date(periodStart) : null,
  periodEnd: periodEnd ? new Date(periodEnd) : null,
  createdAt: new Date("2025-03-07T00:00:00.000Z"),
  usageStart: usageStart ? new Date(usageStart) : null,
})

const day = (value: string) => `${value}T00:00:00.000Z`

describe("eventUsageMonth", () => {
  const bounds = (at: string, owner: UsageAccount) => {
    const { start, end } = eventUsageMonth(new Date(day(at)), owner)
    return [iso(start).slice(0, 10), iso(end).slice(0, 10)]
  }

  test("is the plain usage month of a row that was never stamped", () => {
    expect(bounds("2026-06-20", account(null, null, null))).toEqual([
      "2026-06-07",
      "2026-07-07",
    ])
  })

  test("is the stamped month until a reset is due", () => {
    const free = account(null, null, day("2026-05-20"))
    expect(bounds("2026-06-10", free)).toEqual(["2026-05-20", "2026-06-20"])
    expect(bounds("2026-06-20", free)).toEqual(["2026-06-07", "2026-07-07"])
  })

  test("is the new month before the job has stamped it", () => {
    expect(
      bounds(
        "2026-07-01",
        account(day("2026-06-01"), day("2026-07-01"), day("2026-06-01")),
      ),
    ).toEqual(["2026-07-01", "2026-08-01"])
  })
})

describe("ledgerMonths", () => {
  const at = new Date(day("2026-02-19"))
  const pool = account(day("2026-01-01"), null, day("2026-02-01"))

  test("adds the pool's month when it starts on another day", () => {
    const months = ledgerMonths(
      at,
      account(day("2026-01-20"), null, day("2026-01-20")),
      pool,
    )

    expect(ledgerWindows(months).map(({ start, end }) => [start, end])).toEqual(
      [
        [new Date(day("2026-01-20")), new Date(day("2026-02-20"))],
        [new Date(day("2026-02-01")), new Date(day("2026-02-01"))],
      ],
    )
  })

  test("writes one row when both months start together", () => {
    expect(ledgerMonths(at, pool, pool).pool).toBeNull()
  })

  test("writes only the owner's row without a pool", () => {
    expect(ledgerWindows(ledgerMonths(at, pool, null))).toHaveLength(1)
  })
})

describe("Counters per transition", () => {
  /** Whether a sync at `at` restarts counters stamped `stamp`. */
  const restarts = (at: string, owner: UsageAccount): boolean =>
    eventUsageMonth(new Date(day(at)), owner).start.getTime() !==
    owner.usageStart?.getTime()

  const STAMP = day("2026-06-01")
  const month = (start: string, end: string | null) =>
    account(day(start), end ? day(end) : null, STAMP)

  test.each([
    [
      "upgrade in the running period",
      "2026-06-15",
      month("2026-06-01", "2026-07-01"),
      false,
    ],
    [
      "PayPal upgrade or downgrade, before the next period",
      "2026-06-30",
      month("2026-06-01", "2026-07-01"),
      false,
    ],
    [
      "PayPal upgrade or downgrade, next period",
      "2026-07-01",
      month("2026-07-01", "2026-08-01"),
      true,
    ],
    ["month to year", "2026-06-15", month("2026-06-15", "2027-06-15"), true],
    [
      "Free or trial to a paid plan",
      "2026-06-15",
      month("2026-06-15", "2026-07-15"),
      true,
    ],
    [
      "start of the opt-in trial",
      "2026-06-15",
      month("2026-06-15", "2026-06-29"),
      true,
    ],
    [
      "trial switched, same deadline",
      "2026-06-10",
      month("2026-06-01", "2026-06-15"),
      false,
    ],
    ["renewal", "2026-07-01", month("2026-07-01", "2026-08-01"), true],
    [
      "renewal by a late webhook",
      "2026-07-03",
      month("2026-06-01", "2026-07-01"),
      true,
    ],
    [
      "Custom renewed early, when paid",
      "2026-06-20",
      month("2026-06-01", "2026-08-01"),
      false,
    ],
    [
      "Custom renewed early, next month",
      "2026-07-01",
      month("2026-06-01", "2026-08-01"),
      true,
    ],
    [
      "yearly, next month",
      "2026-07-01",
      month("2026-01-01", "2027-01-01"),
      true,
    ],
    ["lifetime, next month", "2026-07-01", month("2026-01-01", null), true],
    ["Free, one month on", "2026-07-07", account(null, null, STAMP), true],
    [
      "cancel at period end, then Free",
      "2026-07-07",
      account(null, null, STAMP),
      true,
    ],
    [
      "cancelled at once, then Free",
      "2026-06-30",
      account(null, null, STAMP),
      false,
    ],
    [
      "cancelled at once, a month on",
      "2026-07-07",
      account(null, null, STAMP),
      true,
    ],
    [
      "lapsed, then bought again",
      "2026-06-25",
      month("2026-06-25", "2026-07-25"),
      true,
    ],
    [
      "another provider, or paid over a manual grant",
      "2026-06-12",
      month("2026-06-12", "2026-07-12"),
      true,
    ],
    [
      "manual or lifetime grant, first AppSumo code",
      "2026-06-12",
      month("2026-06-12", null),
      true,
    ],
    [
      "next AppSumo code, or one refunded down a rung",
      "2026-06-20",
      month("2026-06-01", null),
      false,
    ],
    [
      "a fall back to an older grant, before its anchor day comes round",
      "2026-06-20",
      month("2026-01-25", null),
      false,
    ],
  ])("%s", (_name, at, owner, expected) => {
    expect(restarts(at, owner)).toBe(expected)
  })

  test("Free restarts once, then monthly from the sign-up day", () => {
    const next = eventUsageMonth(new Date(day("2026-07-07")), {
      ...account(null, null, STAMP),
    })
    expect(iso(next.start)).toBe(day("2026-07-07"))
    expect(restarts("2026-08-06", account(null, null, iso(next.start)))).toBe(
      false,
    )
    expect(restarts("2026-08-07", account(null, null, iso(next.start)))).toBe(
      true,
    )
  })

  test("past_due, then paid, restarts only at the boundary", () => {
    const blocked = month("2026-06-01", "2026-07-01")
    expect(restarts("2026-07-01", blocked)).toBe(true)
    expect(
      restarts(
        "2026-07-04",
        account(day("2026-07-01"), day("2026-08-01"), day("2026-07-01")),
      ),
    ).toBe(false)
  })
})

/**
 * The reproduced cases of `discovery-mac-ledger-two-anchors`: the ledger is
 * filled through the real helpers and read by exact month start, as the
 * counters are.
 */
describe("usage-month ledger", () => {
  const makeLedger = () => {
    const rows = new Set<string>()
    return {
      track(
        contact: string,
        at: string,
        owner: UsageAccount,
        pool: UsageAccount | null = null,
      ) {
        for (const { start } of ledgerWindows(
          ledgerMonths(new Date(day(at)), owner, pool),
        )) {
          rows.add(`${iso(start)}|${contact}`)
        }
      },
      count: (monthStart: string) =>
        [...rows].filter((row) => row.startsWith(`${day(monthStart)}|`)).length,
    }
  }

  test("a pool anchored on another day keeps earlier sub-account contacts", () => {
    const ledger = makeLedger()
    const sub = account(day("2026-01-20"), null, day("2026-01-20"))
    const reseller = account(day("2026-01-01"), null, day("2026-02-01"))

    // Both contacts fall in the sub-account month that began on Jan 20, one
    // before and one after the pool's month began.
    ledger.track("a", "2026-01-25", sub, reseller)
    ledger.track("a", "2026-02-03", sub, reseller)
    ledger.track("b", "2026-02-10", sub, reseller)

    expect(ledger.count("2026-02-01")).toBe(2)
    expect(ledger.count("2026-01-20")).toBe(2)
  })

  test("after a switch, returning contacts count once in the right month", () => {
    const ledger = makeLedger()
    const before = account(day("2026-01-01"), null, day("2026-01-01"))
    // Now Free-like: anchored elsewhere, so the stamped month finishes first.
    const switched = {
      ...account(null, null, day("2026-01-01")),
      createdAt: new Date(day("2025-03-20")),
    }
    ledger.track("a", "2026-01-05", before)
    ledger.track("a", "2026-01-25", switched)

    expect(ledger.count("2026-01-01")).toBe(1)

    ledger.track("a", "2026-02-05", switched)

    expect(ledger.count("2026-01-20")).toBe(1)
  })

  test("the month's sum needs nothing from Redis", () => {
    const ledger = makeLedger()
    const owner = account(day("2026-01-01"), null, day("2026-01-01"))
    ledger.track("a", "2026-01-05", owner)
    ledger.track("b", "2026-01-06", owner)
    ledger.track("a", "2026-02-05", owner)

    expect(ledger.count("2026-02-01")).toBe(1)
  })
})

describe("usage resets over time", () => {
  const HOUR_MS = 60 * 60 * 1000

  /** Syncs hourly from `from` to `to` and returns the instants that reset. */
  const resets = (input: {
    from: string
    to: string
    stamp: string
    publishedAt: (now: Date) => { periodStart: Date; periodEnd: Date }
  }): string[] => {
    let stamp = new Date(input.stamp)
    const seen: string[] = []
    const last = new Date(input.to).getTime()
    for (let t = new Date(input.from).getTime(); t <= last; t += HOUR_MS) {
      const now = new Date(t)
      const published = input.publishedAt(now)
      const { start } = usageMonth(now, {
        ...published,
        createdAt: new Date("2025-03-07T09:00:00.000Z"),
      })
      const { periodStart } = published
      if (isUsageResetDue({ now, monthStart: start, stamp, periodStart })) {
        stamp = start
        seen.push(iso(now))
      }
    }
    return seen
  }
  const period = (start: string, end: string) => ({
    periodStart: new Date(start),
    periodEnd: new Date(end),
  })

  test("resets once per Stripe day 29-31 period when renewals arrive late", () => {
    const periods = [
      period("2026-02-28T10:00:00.000Z", "2026-03-31T10:00:00.000Z"),
      period("2026-03-31T10:00:00.000Z", "2026-04-30T10:00:00.000Z"),
      period("2026-04-30T10:00:00.000Z", "2026-05-31T10:00:00.000Z"),
    ]
    const publishedAt = (now: Date) =>
      periods.findLast(
        ({ periodStart }) => periodStart.getTime() + 2 * HOUR_MS <= +now,
      ) ?? periods[0]

    expect(
      resets({
        from: "2026-02-28T12:00:00.000Z",
        to: "2026-05-30T23:00:00.000Z",
        stamp: "2026-02-28T10:00:00.000Z",
        publishedAt,
      }),
    ).toEqual(["2026-03-31T10:00:00.000Z", "2026-04-30T10:00:00.000Z"])
  })

  test("resets at most once per calendar month when no renewal ever arrives", () => {
    const published = period(
      "2026-02-28T10:00:00.000Z",
      "2026-03-31T10:00:00.000Z",
    )
    const seen = resets({
      from: "2026-02-28T10:00:00.000Z",
      to: "2027-03-01T00:00:00.000Z",
      stamp: "2026-02-28T10:00:00.000Z",
      publishedAt: () => published,
    })

    expect(seen.map((at) => at.slice(0, 7))).toEqual([
      "2026-03",
      "2026-04",
      "2026-05",
      "2026-06",
      "2026-07",
      "2026-08",
      "2026-09",
      "2026-10",
      "2026-11",
      "2026-12",
      "2027-01",
      "2027-02",
    ])
  })
})

describe("nextUsageReset", () => {
  const date = (value: string) => new Date(value)
  const isDueAt = (at: Date, account: UsageAccount, stamp: Date) =>
    isUsageResetDue({
      now: at,
      monthStart: usageMonth(at, account).start,
      stamp,
      periodStart: account.periodStart,
    })

  test.each([
    [
      "a monthly period",
      "2026-03-20T00:00:00Z",
      {
        periodStart: date("2026-03-10T08:00:00Z"),
        periodEnd: date("2026-04-10T08:00:00Z"),
        createdAt: date("2025-01-01T00:00:00Z"),
        usageStart: date("2026-03-10T08:00:00Z"),
      },
      "2026-04-10T08:00:00Z",
    ],
    [
      "a monthly period ending on a later day than it started",
      "2026-03-29T00:00:00Z",
      {
        periodStart: date("2026-02-28T00:00:00Z"),
        periodEnd: date("2026-03-31T00:00:00Z"),
        createdAt: date("2025-01-01T00:00:00Z"),
        usageStart: date("2026-02-28T00:00:00Z"),
      },
      "2026-03-31T00:00:00Z",
    ],
    [
      "a monthly period that starts within a minute",
      "2026-03-20T00:00:00Z",
      {
        periodStart: date("2026-02-28T10:00:30Z"),
        periodEnd: date("2026-03-31T10:00:30Z"),
        createdAt: date("2025-01-01T00:00:00Z"),
        usageStart: date("2026-02-28T10:00:00Z"),
      },
      "2026-03-31T10:00:30Z",
    ],
    [
      "a yearly period",
      "2026-03-20T00:00:00Z",
      {
        periodStart: date("2026-01-31T00:00:00Z"),
        periodEnd: date("2027-01-31T00:00:00Z"),
        createdAt: date("2025-01-01T00:00:00Z"),
        usageStart: date("2026-02-28T00:00:00Z"),
      },
      "2026-03-31T00:00:00Z",
    ],
    [
      "a lifetime grant",
      "2026-05-20T00:00:00Z",
      {
        periodStart: date("2025-02-12T00:00:00Z"),
        periodEnd: null,
        createdAt: date("2025-01-01T00:00:00Z"),
        usageStart: date("2026-05-12T00:00:00Z"),
      },
      "2026-06-12T00:00:00Z",
    ],
    [
      "Free",
      "2026-03-20T00:00:00Z",
      {
        periodStart: null,
        periodEnd: null,
        createdAt: date("2025-01-05T00:00:00Z"),
        usageStart: date("2026-03-05T00:00:00Z"),
      },
      "2026-04-05T00:00:00Z",
    ],
    [
      "Free after a period that started mid-month",
      "2026-03-20T00:00:00Z",
      {
        periodStart: null,
        periodEnd: null,
        createdAt: date("2025-01-05T00:00:00Z"),
        usageStart: date("2026-03-18T00:00:00Z"),
      },
      "2026-04-18T00:00:00Z",
    ],
    [
      "an unstamped row",
      "2026-03-20T00:00:00Z",
      {
        periodStart: null,
        periodEnd: null,
        createdAt: date("2025-01-05T00:00:00Z"),
        usageStart: null,
      },
      "2026-04-05T00:00:00Z",
    ],
  ])("is the first moment a reset is due for %s", (_label, now, account, expected) => {
    const reset = nextUsageReset(date(now), account)

    expect(reset).toEqual(date(expected))
    // An unstamped row is stamped with the month running now.
    const stamp = account.usageStart ?? usageMonth(date(now), account).start
    expect(isDueAt(reset, account, stamp)).toBe(true)
    const earlier = [reset.getTime() - 60_000]
    for (let at = date(now).getTime(); at < reset.getTime(); at += 3_600_000) {
      earlier.push(at)
    }
    expect(
      earlier.filter((at) => isDueAt(new Date(at), account, stamp)),
    ).toEqual([])
  })

  test("is the reset after the one already due", () => {
    const account: UsageAccount = {
      periodStart: null,
      periodEnd: null,
      createdAt: date("2025-01-05T00:00:00Z"),
      usageStart: date("2026-01-05T00:00:00Z"),
    }

    expect(nextUsageReset(date("2026-03-20T00:00:00Z"), account)).toEqual(
      date("2026-04-05T00:00:00Z"),
    )
  })
})
