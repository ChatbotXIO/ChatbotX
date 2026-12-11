/** Redis live-counter hash key for a scope id, namespaced by `label`. */
export const liveKeyFor = (label: string, id: string): string =>
  `${label}-live:${id}`

/** Redis row-cache key for a scope id, namespaced by `label`. */
export const cacheKeyFor = (label: string, id: string): string =>
  `${label}:${id}`

export const USER_QUOTA_LABEL = "user-quota"

/** Live-counter / row-cache namespace of the enterprise `DeploymentQuota` row. */
export const DEPLOYMENT_QUOTA_LABEL = "deployment-quota"

/** Id of the single enterprise `DeploymentQuota` row. */
export const DEPLOYMENT_QUOTA_ID = "deployment"

/**
 * Field of the deployment live-counter hash naming the UTC month (ISO start)
 * its period counters belong to.
 */
export const DEPLOYMENT_QUOTA_PERIOD_FIELD = "periodStart"

/** The deployment live counters that restart every UTC month. */
export const DEPLOYMENT_PERIOD_METRICS = ["mac", "monthlyBotMessages"] as const

/**
 * Lua body moving the hash `KEYS[1]` to the month held by `periodArg`: when
 * its marker names another month, every period counter restarts at 0 and
 * the marker moves (sets `rolled = 1`). A hash with no marker is left alone
 * (the quota sync adopts it).
 */
const rollPeriodLua = (periodArg: string): string => `
local marker = redis.call("HGET", KEYS[1], "${DEPLOYMENT_QUOTA_PERIOD_FIELD}")
if marker and marker ~= ${periodArg} then
  redis.call("HSET", KEYS[1], ${DEPLOYMENT_PERIOD_METRICS.map((metric) => `"${metric}", "0"`).join(", ")}, "${DEPLOYMENT_QUOTA_PERIOD_FIELD}", ${periodArg})
  rolled = 1
end`

/**
 * Atomically moves the deployment live-counter hash `KEYS[1]` to the month
 * `ARGV[1]` (see {@link rollPeriodLua}). Returns 1 when it rolled the hash.
 * Shared by every writer and reader of the period counters so a counter from
 * last month is never read or raised as this month's.
 */
export const ROLL_DEPLOYMENT_PERIOD_LUA = `
local rolled = 0
${rollPeriodLua("ARGV[1]")}
return rolled
`

/** Ops of {@link LIVE_COUNTER_APPLY_LUA}. */
export const LIVE_COUNTER_OPS = {
  /** Add 1 within the limit `ARGV[4]` (negative = unlimited). */
  admit: "admit",
  /** Add `ARGV[4]`. */
  increment: "increment",
  /** Subtract `ARGV[4]`, floored at 0. */
  decrement: "decrement",
} as const

export type LiveCounterOp =
  (typeof LIVE_COUNTER_OPS)[keyof typeof LIVE_COUNTER_OPS]

/** Result codes of {@link LIVE_COUNTER_APPLY_LUA}. */
export const LIVE_COUNTER_APPLY_CODES = {
  missing: -1,
  refused: 0,
  applied: 1,
} as const

/**
 * One round trip for a live-counter change: with a non-empty `ARGV[1]` the
 * hash is first rolled to that UTC month (see {@link rollPeriodLua}), then op
 * `ARGV[3]` is applied to field `ARGV[2]` with amount `ARGV[4]`. Returns
 * `{ code, value }` (see {@link LIVE_COUNTER_APPLY_CODES}): a missing field
 * is never written (`missing`), so the caller cold-seeds it and retries; a
 * refused admission returns the current value. With an empty `ARGV[1]` it
 * works on any live hash.
 */
export const LIVE_COUNTER_APPLY_LUA = `
local function toint(v) local n = tonumber(v) if n and n == math.floor(n) then return n end return nil end
local rolled = 0
if ARGV[1] ~= "" then
${rollPeriodLua("ARGV[1]")}
end
local raw = redis.call("HGET", KEYS[1], ARGV[2])
if not raw then return { ${LIVE_COUNTER_APPLY_CODES.missing}, 0 } end
local current, amount = toint(raw), toint(ARGV[4])
if not current then
  return redis.error_reply("ERR live counter field is not an integer")
end
if not amount then
  return redis.error_reply("ERR live counter argument is not an integer")
end
local op = ARGV[3]
if op == "${LIVE_COUNTER_OPS.admit}" then
  local normalized = math.max(0, current)
  if amount >= 0 and normalized + 1 > amount then
    return { ${LIVE_COUNTER_APPLY_CODES.refused}, normalized }
  end
  redis.call("HSET", KEYS[1], ARGV[2], normalized + 1)
  return { ${LIVE_COUNTER_APPLY_CODES.applied}, normalized + 1 }
end
if op == "${LIVE_COUNTER_OPS.increment}" then
  return { ${LIVE_COUNTER_APPLY_CODES.applied}, redis.call("HINCRBY", KEYS[1], ARGV[2], amount) }
end
if op == "${LIVE_COUNTER_OPS.decrement}" then
  local next = math.max(0, current - amount)
  redis.call("HSET", KEYS[1], ARGV[2], next)
  return { ${LIVE_COUNTER_APPLY_CODES.applied}, next }
end
return redis.error_reply("ERR unknown live counter op")
`

/**
 * Raises one live counter to `ARGV[4]` only when it is behind. A non-empty
 * `ARGV[1]` names a period marker field that must equal `ARGV[2]` first, so a
 * counter that already rolled to another period is never touched. Atomic, so
 * an `HINCRBY` cannot be lost between a separate HGET and HSET.
 */
export const RAISE_LIVE_COUNTER_LUA = `
if ARGV[1] ~= "" then
  local storedPeriod = redis.call("HGET", KEYS[1], ARGV[1])
  if storedPeriod ~= ARGV[2] then
    return 0
  end
end

local currentValue = tonumber(redis.call("HGET", KEYS[1], ARGV[3]))
local nextValue = tonumber(ARGV[4])
if not currentValue or nextValue > currentValue then
  redis.call("HSET", KEYS[1], ARGV[3], ARGV[4])
  return 1
end

return 0
`
