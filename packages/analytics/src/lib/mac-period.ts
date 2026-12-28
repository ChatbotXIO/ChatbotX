import { formatInTimeZone } from "date-fns-tz"

export function truncateHourInTimezone(date: Date, timezone: string): Date {
  const zonedIso = formatInTimeZone(date, timezone, "yyyy-MM-dd'T'HH:00:00XXX")
  return new Date(zonedIso)
}

export function calcEndOfDayTtl(timezone = "UTC"): number {
  const now = new Date()
  const endOfDayIso = formatInTimeZone(
    now,
    timezone,
    "yyyy-MM-dd'T'23:59:59XXX",
  )
  const endOfDay = new Date(endOfDayIso)
  const diffMs = endOfDay.getTime() - now.getTime()
  return Math.max(Math.floor(diffMs / 1000), 60)
}

export function secondsUntilEndOfHour(now: Date): number {
  return 3600 - (now.getUTCMinutes() * 60 + now.getUTCSeconds())
}

export function workspaceMacCacheKey(workspaceId: string): string {
  return `mac:count:ws:${workspaceId}`
}

export function startOfMinuteUtc(date: Date): Date {
  const truncated = new Date(date)
  truncated.setUTCSeconds(0, 0)
  return truncated
}

/**
 * Adds `months` to `anchor`, clamping the day to the last day of the target
 * month. This mirrors PostgreSQL `timestamp + interval 'N month'` semantics
 * (e.g. Jan 31 + 1 month = Feb 28) so JS-computed period bounds stay identical
 * to those produced by the SQL backfill. Naive `Date.setUTCMonth` overflows
 * instead (Jan 31 + 1 month = Mar 3), which would create mismatched period
 * rows.
 */
function addMonthsClampedUtc(anchor: Date, months: number): Date {
  const monthIndex = anchor.getUTCMonth() + months
  const targetYear = anchor.getUTCFullYear() + Math.floor(monthIndex / 12)
  const targetMonth = ((monthIndex % 12) + 12) % 12
  // Day 0 of next month resolves to the last day of the target month.
  const lastDay = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate()
  const day = Math.min(anchor.getUTCDate(), lastDay)
  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      day,
      anchor.getUTCHours(),
      anchor.getUTCMinutes(),
      0,
      0,
    ),
  )
}

export type AnchoredPeriodBounds = {
  start: Date
  end: Date
}

/**
 * Returns the billing period containing `occurredAt`, anchored to the
 * day/hour/minute of `billingPeriodStart` (the `Billing.periodStart` of the
 * active billing record). Bounds are always computed as `anchor + k months`
 * (clamped) so they are stable and overflow-free. End = start + 1 month.
 */
export function anchoredPeriod(
  occurredAt: Date,
  billingPeriodStart: Date,
): AnchoredPeriodBounds {
  const anchor = startOfMinuteUtc(billingPeriodStart)

  // Estimate the month offset, then correct for clamping/boundary drift.
  let months =
    (occurredAt.getUTCFullYear() - anchor.getUTCFullYear()) * 12 +
    (occurredAt.getUTCMonth() - anchor.getUTCMonth())

  let start = addMonthsClampedUtc(anchor, months)
  while (start.getTime() > occurredAt.getTime()) {
    months -= 1
    start = addMonthsClampedUtc(anchor, months)
  }

  let end = addMonthsClampedUtc(anchor, months + 1)
  while (end.getTime() <= occurredAt.getTime()) {
    months += 1
    start = end
    end = addMonthsClampedUtc(anchor, months + 1)
  }

  return { start, end }
}

/** The longest billing period that is itself one usage month. */
const MAX_MONTHLY_BILLING_PERIOD_MS = 32 * 24 * 60 * 60 * 1000

/**
 * The month containing `now` over which `UserQuota.macUsed`,
 * `monthlyBotMessagesUsed` and `monthlyAiCreditsUsed` count. A running billing
 * period of 32 days or less is that month, so a cycle renewing on day 29-31 is not cut short. Once it has
 * ended and no renewal is published yet, the month is anchored on `periodEnd`,
 * where the next period starts. Otherwise the month is anchored on
 * `periodStart`, or on `createdAt` without one.
 */
export function usageMonth(
  now: Date,
  owner: {
    periodStart: Date | null
    periodEnd: Date | null
    createdAt: Date
  },
): AnchoredPeriodBounds {
  const { periodStart, periodEnd, createdAt } = owner

  if (
    periodStart &&
    periodEnd &&
    periodEnd.getTime() - periodStart.getTime() <= MAX_MONTHLY_BILLING_PERIOD_MS
  ) {
    // The stamp is this start cut to the minute, so compare at that precision.
    const start = startOfMinuteUtc(periodStart)
    if (start <= now && now < periodEnd) {
      return { start, end: periodEnd }
    }
    if (now >= periodEnd) {
      return anchoredPeriod(now, periodEnd)
    }
  }

  return anchoredPeriod(now, periodStart ?? createdAt)
}

/**
 * Whether the counters stamped with the usage month starting at `stamp` must
 * restart: a later month has started, and either a billing period newer than
 * the stamp began or the stamped month is over. The month start alone also
 * moves when nothing was bought (no period left, or an older grant).
 */
export function isUsageResetDue(input: {
  now: Date
  monthStart: Date
  stamp: Date
  periodStart: Date | null
}): boolean {
  const { now, monthStart, periodStart } = input
  const stamp = startOfMinuteUtc(input.stamp)
  if (monthStart <= stamp) {
    return false
  }
  const newPeriod =
    periodStart !== null && startOfMinuteUtc(periodStart) > stamp
  return newPeriod || now >= anchoredPeriod(stamp, stamp).end
}

/** What decides which usage month an owner's (or pool's) activity counts in. */
export type UsageAccount = {
  periodStart: Date | null
  periodEnd: Date | null
  /** Anchors the month when there is no `periodStart`. */
  createdAt: Date
  /** `UserQuota.monthlyBotMessagesPeriodStart`: the month being counted. */
  usageStart: Date | null
}

/** A `UserQuota` row as a {@link UsageAccount}. */
export function toUsageAccount(
  quota: {
    periodStart: Date | null
    periodEnd: Date | null
    monthlyBotMessagesPeriodStart?: Date | null
  },
  createdAt: Date,
): UsageAccount {
  return {
    periodStart: quota.periodStart,
    periodEnd: quota.periodEnd,
    createdAt,
    usageStart: quota.monthlyBotMessagesPeriodStart ?? null,
  }
}

/**
 * The usage month an event at `occurredAt` counts in: the stamped month, or the
 * new one once a reset is due. Ledger writers and the reset job share this, so
 * rows written just before the job runs are already under the month it stamps.
 */
export function eventUsageMonth(
  occurredAt: Date,
  account: UsageAccount,
): AnchoredPeriodBounds {
  const month = usageMonth(occurredAt, account)
  if (!account.usageStart) {
    return month
  }

  const stamp = startOfMinuteUtc(account.usageStart)
  const due = isUsageResetDue({
    now: occurredAt,
    monthStart: month.start,
    stamp,
    periodStart: account.periodStart,
  })
  if (due || month.start.getTime() === stamp.getTime()) {
    return month
  }
  return { start: stamp, end: anchoredPeriod(stamp, stamp).end }
}

/**
 * The first moment `isUsageResetDue` turns true for the account as it stands: a
 * later usage month has started and the month counted now is at least a month
 * old. A billing period published before that date restarts the counters early.
 */
export function nextUsageReset(now: Date, account: UsageAccount): Date {
  // Unstamped, or already due: the month the reset job is about to stamp.
  const stamp = eventUsageMonth(now, account).start
  const nextMonthStart = usageMonth(stamp, account).end
  const stampedMonthEnd = anchoredPeriod(stamp, stamp).end
  return nextMonthStart > stampedMonthEnd ? nextMonthStart : stampedMonthEnd
}

/** The ledger rows one event of a workspace is written under. */
export type LedgerMonths = {
  /** The workspace owner's usage month. */
  owner: AnchoredPeriodBounds
  /** Start of the reseller pool's month, when it differs from the owner's. */
  pool: Date | null
}

/** `pool` is the reseller's account when the owner is their sub-account. */
export function ledgerMonths(
  occurredAt: Date,
  owner: UsageAccount,
  pool: UsageAccount | null,
): LedgerMonths {
  const ownerMonth = eventUsageMonth(occurredAt, owner)
  const poolStart = pool ? eventUsageMonth(occurredAt, pool).start : null
  return {
    owner: ownerMonth,
    pool:
      poolStart && poolStart.getTime() !== ownerMonth.start.getTime()
        ? poolStart
        : null,
  }
}

/**
 * The `WorkspaceMac` windows of {@link LedgerMonths}. The pool's row ends where
 * it starts, so no "current row" reader (`periodEnd > now`) ever adds it again.
 */
export function ledgerWindows(months: LedgerMonths): AnchoredPeriodBounds[] {
  const { owner, pool } = months
  return pool ? [owner, { start: pool, end: pool }] : [owner]
}

/**
 * First instant (UTC) of the calendar month containing `date`, moved by
 * `offsetMonths` whole months (e.g. `-12` = the same month a year earlier).
 */
export function utcMonthStart(date: Date, offsetMonths = 0): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offsetMonths, 1),
  )
}

/** The UTC calendar month containing `date`: `[start, end)`. */
export function utcMonthBounds(date: Date): { start: Date; end: Date } {
  return { start: utcMonthStart(date), end: utcMonthStart(date, 1) }
}
