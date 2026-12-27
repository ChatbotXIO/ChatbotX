import type { EntityStatusCode } from "../ads-entity-management/schema"
import type { NetworkChange, NetworkFailureReason } from "./schema"

/** Events one read of one network keeps; a window with more is read in pieces (`pageEvents`). */
export const NETWORK_READ_CAP = 300

/** What one network answered for a window, before paging. */
export type NetworkRead =
  | {
      status: "ok"
      events: NetworkChange[]
      /** Oldest time the read reached when it was cut at its bound; null when it ended on its own. */
      floorMs: number | null
      /** True when every row the read returned (before any filter) is in the floor's own second: a second too dense to read. */
      isFloorSaturated?: boolean
      /** The read was cut and cannot be continued (no usable order, or nothing of it falls in the window): what is here is all there is. */
      cannotContinue?: boolean
    }
  | {
      status: "unavailable"
      reason: NetworkFailureReason
      retryAfterSeconds?: number
    }

const SECOND_MS = 1000

/** Whether every time is in the second of `floorMs`. */
export const isOnlyInSecondOf = (
  floorMs: number,
  timesMs: readonly number[],
): boolean =>
  timesMs.every(
    (time) => Math.floor(time / SECOND_MS) === Math.floor(floorMs / SECOND_MS),
  )

/** Failure codes of the status writers and readers, narrowed to what a history read can say. */
export function reasonOfCode(code: EntityStatusCode): NetworkFailureReason {
  switch (code) {
    case "notConnected":
    case "reconnectRequired":
    case "permissionMissing":
    case "throttled":
      return code
    default:
      return "providerUnavailable"
  }
}

export const unavailable = (
  code: EntityStatusCode,
  retryAfterSeconds?: number,
): NetworkRead => ({
  status: "unavailable",
  reason: reasonOfCode(code),
  ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
})
