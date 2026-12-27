import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "../logger"
import type { NetworkHistoryNetwork } from "./schema"

/**
 * Admission of the live reads of the network's change history. A person or an
 * agent is waiting, like for a write, so it is its own small class: a
 * workspace may make this many history reads of a network a clock minute (each one costs
 * the network one to a few requests, counted by the network's own gates on
 * top: Meta's points and throttle gate, Google's daily operations). Redis
 * failing REFUSES the read (fail closed): the history is optional, a read that
 * cannot be counted is not sent, and our own entries are still answered.
 */
export const NETWORK_HISTORY_CALLS_PER_MINUTE = {
  // Meta counts every attempt as a point on top (`chargeMetaPoints`).
  meta: 30,
  // One call is one operation of the project's daily Google budget (Explorer 2,304): kept small.
  google: 6,
} as const satisfies Record<NetworkHistoryNetwork, number>
const MINUTE_MS = 60_000
const STORE_UNAVAILABLE_RETRY_SECONDS = 60

export type NetworkHistoryAdmission =
  | { admitted: true }
  | {
      admitted: false
      reason: "workspaceLimit" | "storeUnavailable"
      retryAfterSeconds: number
    }

export async function admitNetworkHistoryRead(input: {
  workspaceId: string
  network: NetworkHistoryNetwork
  now?: number
}): Promise<NetworkHistoryAdmission> {
  const now = input.now ?? Date.now()
  const minute = Math.floor(now / MINUTE_MS)
  try {
    const calls = await distributedStore.incrWithWindow(
      `ads:network-history-calls:${input.network}:${input.workspaceId}:${minute}`,
      MINUTE_MS / 1000,
    )
    return calls > NETWORK_HISTORY_CALLS_PER_MINUTE[input.network]
      ? {
          admitted: false,
          reason: "workspaceLimit",
          retryAfterSeconds: Math.max(
            1,
            Math.ceil(((minute + 1) * MINUTE_MS - now) / 1000),
          ),
        }
      : { admitted: true }
  } catch (err) {
    logger.warn(
      { err, workspaceId: input.workspaceId },
      "Ads network history admission unavailable",
    )
    return {
      admitted: false,
      reason: "storeUnavailable",
      retryAfterSeconds: STORE_UNAVAILABLE_RETRY_SECONDS,
    }
  }
}
