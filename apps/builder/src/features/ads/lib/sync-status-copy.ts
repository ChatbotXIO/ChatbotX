import type { SyncHealth } from "@chatbotx.io/business/ads-sync/schema"
import { ORPCError } from "@orpc/client"

type SyncAccount = SyncHealth["accounts"][number]
type SyncErrorCategory = NonNullable<SyncAccount["lastErrorCategory"]>
type NetworkStatus = SyncHealth["networkStatuses"][number]

/** Which short reason line a failing account shows. */
export const ERROR_KEY_BY_CATEGORY: Partial<Record<SyncErrorCategory, string>> =
  {
    reconnectRequired: "reconnectRequired",
    notConnected: "reconnectRequired",
    // The connection no longer reaches the account: reconnecting (or granting access) is the fix.
    permission: "reconnectRequired",
    tooLarge: "incomplete",
  }

/** Which sentence a failed account listing shows. */
export const DISCOVERY_FAILURE_KEY_BY_CATEGORY: Partial<
  Record<SyncErrorCategory, string>
> = {
  reconnectRequired: "reconnectRequired",
  notConnected: "reconnectRequired",
  permission: "permission",
  throttled: "throttled",
}

/** The network line shown instead of accounts when the network does not sync. */
export const NETWORK_OFF_KEY_BY_STATUS: Partial<
  Record<NetworkStatus["syncStatus"], string>
> = {
  switchedOff: "ads.connections.sync.network.switchedOff",
  noCredential: "ads.connections.sync.network.noCredential",
}

/** The line a pass that has not run yet shows. */
export const PASS_KEY_BY_STATUS: Partial<
  Record<SyncAccount["passStatus"], string>
> = {
  running: "ads.connections.sync.pass.running",
  queued: "ads.connections.sync.pass.queued",
  postponed: "ads.connections.sync.pass.postponed",
}

/** Why a request was refused, by error code: the toast that explains it (cooldown and a running pass are handled apart). */
const REFUSAL_KEY_BY_CODE: Readonly<Record<string, string>> = {
  adsSyncDisabled: "ads.connections.sync.refusal.disabled",
  adAccountNotSynced: "ads.connections.sync.refusal.notSyncable",
  adAccountNotSyncable: "ads.connections.sync.refusal.notSyncable",
  adsNoConnection: "ads.connections.sync.rediscover.noConnection",
  trialExpired: "ads.connections.sync.refusal.planExpired",
  workspaceBlocked: "ads.connections.sync.refusal.planExpired",
}

export const refusalKeyOf = (error: unknown): string | null =>
  error instanceof ORPCError ? (REFUSAL_KEY_BY_CODE[error.code] ?? null) : null

export const errorCodeOf = (error: unknown): string | null =>
  error instanceof ORPCError ? error.code : null

/** The `retryAfterSeconds` a refusal carries, if any. */
export const retryAfterSecondsOf = (error: unknown): number | null => {
  if (!(error instanceof ORPCError)) {
    return null
  }
  const data: unknown = error.data
  const retryAfterSeconds =
    typeof data === "object" && data !== null && "retryAfterSeconds" in data
      ? data.retryAfterSeconds
      : null
  return typeof retryAfterSeconds === "number" ? retryAfterSeconds : null
}
