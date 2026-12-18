import { ORPCError } from "@orpc/client"

const RECONNECT_CODES: ReadonlySet<string> = new Set([
  "adsReconnectRequired",
  "messagingAdsReconnectRequired",
])

/** The partnership Reconnect fixes it: the ad network says a permission is missing (`adsReconnectRequired`) or the connection is dead (`messagingAdsReconnectRequired`). */
export function isAdsReconnectRequired(error: unknown): boolean {
  return error instanceof ORPCError && RECONNECT_CODES.has(error.code)
}

/** The text to show for a failed ads call: the reconnect hint, else the server's message, else the fallback. */
export function adsErrorMessage(
  error: unknown,
  texts: { reconnectRequired: string; fallback: string },
): string {
  if (isAdsReconnectRequired(error)) {
    return texts.reconnectRequired
  }
  return error instanceof Error ? error.message : texts.fallback
}
