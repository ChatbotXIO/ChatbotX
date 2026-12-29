/**
 * Meta Graph API surfaces per-business quota usage via the
 * `X-Business-Use-Case-Usage` response header. Parsing it lets the historical
 * sync proactively throttle concurrency before hitting 429 — the universal
 * pattern in mature bot platforms.
 *
 * Header shape (JSON-encoded):
 *   { "<businessId>": [{ call_count, total_cputime, total_time,
 *                        estimated_time_to_regain_access }] }
 */

export type BucUsage = {
  callCount: number
  totalCpuTime: number
  totalTime: number
  estimatedTimeToRegainAccess: number
}

type RawBucEntry = {
  call_count?: number
  total_cputime?: number
  total_time?: number
  estimated_time_to_regain_access?: number
}

const MS_PER_MINUTE = 60_000

/**
 * `estimated_time_to_regain_access` is in MINUTES (Meta: Graph API "Rate
 * Limits"), not seconds. The one place that converts it, so no caller guesses
 * the unit again.
 */
export const estimatedMinutesToMs = (minutes: number): number =>
  minutes * MS_PER_MINUTE

/** Returns the first BUC entry in the header, or `null` if absent/malformed. */
export const parseBucHeader = (header: string | null): BucUsage | null => {
  if (!header) {
    return null
  }
  try {
    const parsed = JSON.parse(header) as Record<string, RawBucEntry[]>
    const firstBucket = Object.values(parsed)[0]
    const entry = firstBucket?.[0]
    if (!entry) {
      return null
    }
    return {
      callCount: entry.call_count ?? 0,
      totalCpuTime: entry.total_cputime ?? 0,
      totalTime: entry.total_time ?? 0,
      estimatedTimeToRegainAccess: entry.estimated_time_to_regain_access ?? 0,
    }
  } catch {
    return null
  }
}

/**
 * The worst of several readings of the same Page's quota (a batch carries one
 * per sub-request, plus the call's own): the highest of each figure, so the
 * caller backs off for the most pressed reading. `null` when none was sent.
 */
export const mergeBucUsage = (
  readings: readonly (BucUsage | null)[],
): BucUsage | null => {
  const present = readings.filter(
    (reading): reading is BucUsage => reading !== null,
  )
  if (present.length === 0) {
    return null
  }
  return {
    callCount: Math.max(...present.map((usage) => usage.callCount)),
    totalCpuTime: Math.max(...present.map((usage) => usage.totalCpuTime)),
    totalTime: Math.max(...present.map((usage) => usage.totalTime)),
    estimatedTimeToRegainAccess: Math.max(
      ...present.map((usage) => usage.estimatedTimeToRegainAccess),
    ),
  }
}

/**
 * Maps BUC usage to a recommended concurrency. Returns 0 when the bucket is
 * exhausted (caller must pause until `estimatedTimeToRegainAccess`).
 */
export const concurrencyForUsage = (usage: BucUsage | null): number => {
  if (!usage) {
    return 5
  }
  if (usage.estimatedTimeToRegainAccess > 0) {
    return 0
  }
  const peak = Math.max(usage.callCount, usage.totalCpuTime, usage.totalTime)
  if (peak < 50) {
    return 5
  }
  if (peak < 75) {
    return 3
  }
  if (peak < 90) {
    return 1
  }
  return 0
}

type RawAppUsage = {
  call_count?: number
  total_cputime?: number
  total_time?: number
}

/**
 * `X-App-Usage`: percentages of the app's rolling-hour budget. The header
 * carries no time, so the peak is all there is to read.
 */
export const parseAppUsageHeader = (
  header: string | null | undefined,
): number | null => {
  if (!header) {
    return null
  }
  try {
    const parsed = JSON.parse(header) as RawAppUsage
    return Math.max(
      parsed.call_count ?? 0,
      parsed.total_cputime ?? 0,
      parsed.total_time ?? 0,
    )
  } catch {
    return null
  }
}

/** The longest `estimated_time_to_regain_access` (minutes) over every bucket and entry, in ms. */
export const maxBucRegainMs = (
  header: string | null | undefined,
): number | null => {
  if (!header) {
    return null
  }
  try {
    const parsed = JSON.parse(header) as Record<string, RawBucEntry[]>
    let maxMinutes = 0
    for (const entries of Object.values(parsed)) {
      for (const entry of entries) {
        maxMinutes = Math.max(
          maxMinutes,
          entry.estimated_time_to_regain_access ?? 0,
        )
      }
    }
    return maxMinutes > 0 ? estimatedMinutesToMs(maxMinutes) : null
  } catch {
    return null
  }
}

/** Usage (percent of the rolling budget) from which a read pauses instead of going on. */
export const READ_USAGE_EXHAUSTED_PERCENT = 90

/** The pause for an exhausted budget that names no time to regain access. */
export const READ_USAGE_EXHAUSTED_PAUSE_MS = 30_000

type UsageHeaders = { get: (name: string) => string | null }

const isExhausted = (percent: number | null | undefined): boolean =>
  typeof percent === "number" &&
  Number.isFinite(percent) &&
  percent >= READ_USAGE_EXHAUSTED_PERCENT

const finiteOrZero = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0

/**
 * The highest usage percentage of `X-Business-Use-Case-Usage` over every
 * bucket and entry, or `null` when the header is absent or not a JSON object
 * (no reading, which is not the same as a reading of zero). Defensive: an
 * entry that is not an object is skipped (a header with no readable entry is
 * no reading), and a non-number figure reads 0.
 */
const maxBucUsagePercent = (
  header: string | null | undefined,
): number | null => {
  if (!header) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(header)
    if (typeof parsed !== "object" || parsed === null) {
      return null
    }
    let peak = 0
    let hasEntry = false
    for (const bucket of Object.values(parsed)) {
      if (!Array.isArray(bucket)) {
        continue
      }
      for (const entry of bucket as unknown[]) {
        if (typeof entry !== "object" || entry === null) {
          continue
        }
        hasEntry = true
        const figures = entry as RawBucEntry
        peak = Math.max(
          peak,
          finiteOrZero(figures.call_count),
          finiteOrZero(figures.total_cputime),
          finiteOrZero(figures.total_time),
        )
      }
    }
    return hasEntry ? peak : null
  } catch {
    return null
  }
}

/**
 * How long the next read should wait, from the quota headers of the answer to
 * this one: the Business Use Case header's longest regain estimate (minutes,
 * converted), else a fixed pause when either usage header reads exhausted.
 * `null` while the budget has room. Callers bound the wait to their own time.
 */
export const usagePauseMs = (
  headers: UsageHeaders | undefined,
): number | null => {
  const bucHeader = headers?.get("x-business-use-case-usage")
  const regainMs = maxBucRegainMs(bucHeader)
  if (regainMs !== null) {
    return regainMs
  }
  const appPercent = parseAppUsageHeader(headers?.get("x-app-usage"))
  if (isExhausted(maxBucUsagePercent(bucHeader)) || isExhausted(appPercent)) {
    return READ_USAGE_EXHAUSTED_PAUSE_MS
  }
  return null
}

/**
 * What one call to a channel told us about the budget of the account it was
 * made for, whatever the channel: the share of the budget in use and how long
 * until access is regained. `null` for a figure the response did not carry.
 */
export type RateUsage = {
  usagePercent: number | null
  regainAfterMs: number | null
}

const maxOfPresent = (figures: readonly (number | null)[]): number | null => {
  const present = figures.filter(
    (figure): figure is number => figure !== null && Number.isFinite(figure),
  )
  return present.length === 0 ? null : Math.max(...present)
}

/**
 * The reading of one Graph response: the highest usage over the Business Use
 * Case and app headers, and the longest regain estimate. `null` when neither
 * header carries a readable figure.
 */
export const rateUsageFromHeaders = (
  headers: UsageHeaders | undefined,
): RateUsage | null => {
  const bucHeader = headers?.get("x-business-use-case-usage")
  const usagePercent = maxOfPresent([
    maxBucUsagePercent(bucHeader),
    parseAppUsageHeader(headers?.get("x-app-usage")),
  ])
  const regainAfterMs = maxBucRegainMs(bucHeader)
  if (usagePercent === null && regainAfterMs === null) {
    return null
  }
  return { usagePercent, regainAfterMs }
}

/** The worst of several readings (highest of each figure); `null` when there is none. */
export const worstRateUsage = (
  readings: readonly (RateUsage | null | undefined)[],
): RateUsage | null => {
  const present = readings.filter(
    (reading): reading is RateUsage => reading != null,
  )
  if (present.length === 0) {
    return null
  }
  return {
    usagePercent: maxOfPresent(present.map((r) => r.usagePercent)),
    regainAfterMs: maxOfPresent(present.map((r) => r.regainAfterMs)),
  }
}

const isUsageHeaders = (value: unknown): value is UsageHeaders =>
  typeof value === "object" &&
  value !== null &&
  "get" in value &&
  typeof value.get === "function"

/**
 * The reading carried by a FAILED Graph call. The headers ride the response of
 * the error the HTTP client kept as the thrown exception's origin
 * (`getOriginError()`); the error's own fields do not carry them. `null` for
 * an error with no response (timeout, dropped connection, a local refusal).
 */
export const rateUsageFromError = (error: unknown): RateUsage | null => {
  const origin =
    typeof error === "object" &&
    error !== null &&
    "getOriginError" in error &&
    typeof error.getOriginError === "function"
      ? (error.getOriginError() as unknown)
      : error
  const response =
    typeof origin === "object" && origin !== null && "response" in origin
      ? origin.response
      : undefined
  const headers =
    typeof response === "object" && response !== null && "headers" in response
      ? response.headers
      : undefined
  return isUsageHeaders(headers) ? rateUsageFromHeaders(headers) : null
}
