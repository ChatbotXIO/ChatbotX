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

/**
 * Atomically moves the deployment live-counter hash `KEYS[1]` to the month
 * `ARGV[1]`: when its period marker names another month, both period
 * counters (MAC, monthly bot messages) restart at 0 and the marker moves. A
 * hash with no marker is left alone (the quota sync adopts it). Returns 1 when
 * it rolled the hash. Shared by every writer and reader of the period
 * counters so a counter from last month is never read or raised as this
 * month's.
 */
export const ROLL_DEPLOYMENT_PERIOD_LUA = `
local marker = redis.call("HGET", KEYS[1], "periodStart")
if marker and marker ~= ARGV[1] then
  redis.call("HSET", KEYS[1], "mac", "0", "monthlyBotMessages", "0", "periodStart", ARGV[1])
  return 1
end
return 0
`
