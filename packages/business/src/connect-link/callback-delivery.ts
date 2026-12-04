import { connectLinkRepository } from "@chatbotx.io/database/repositories"
import type { ConnectLinkModel } from "@chatbotx.io/database/types"
import { logger } from "../logger"
import { pinnedPost } from "../net/pinned-fetch"
import { checkSsrfSafety } from "../net/ssrf-guard"
import { connectLinkService, deriveConnectLinkStatus } from "./service"

/**
 * Connect-link callback delivery and the expiry sweep.
 *
 * Node-only (undici). Deliberately NOT re-exported from `./index`: import it
 * from `@chatbotx.io/business/connect-link/callback-delivery` in worker code
 * only (AGENTS.md invariant 25). Workspace-scoped work honors invariant 15 via
 * `isBlocked`: a blocked owner is a bare skip, so the row is retried once its
 * lease lapses and never dead-letters.
 */

export const CALLBACK_MAX_ATTEMPTS = 8
const CLAIM_LIMIT = 20
const LEASE_SECONDS = 120
const REQUEST_TIMEOUT_MS = 10_000
const BASE_BACKOFF_SECONDS = 30
const MAX_BACKOFF_SECONDS = 6 * 60 * 60
const RETENTION_DAYS = 90
const PURGE_LIMIT = 500
const EXPIRY_BATCH = 200

export type ConnectLinkCallbackEvent = {
  eventId: string
  type: "connect_link.connected" | "connect_link.expired"
  linkId: string
  workspaceId: string
  provider: string
  status: "connected" | "expired"
  connectionId: string | null
  inboxId: string | null
  externalAccountId: string | null
  occurredAt: string
}

/** One terminal event per link; `eventId` is stable across retries, `occurredAt` is not. */
export const buildCallbackEvent = (
  link: ConnectLinkModel,
): ConnectLinkCallbackEvent | null => {
  const status = deriveConnectLinkStatus(link)
  if (status !== "connected" && status !== "expired") {
    return null
  }
  const occurredAt =
    status === "connected" ? link.consumedAt : link.expiredRecordedAt
  return {
    eventId: `${link.id}:${status}`,
    type: `connect_link.${status}`,
    linkId: link.id,
    workspaceId: link.workspaceId,
    provider: link.provider,
    status,
    connectionId: link.resultConnectionId,
    inboxId: link.resultInboxId,
    externalAccountId: link.resultExternalAccountId,
    occurredAt: (occurredAt ?? new Date()).toISOString(),
  }
}

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")

/** HMAC-SHA256 over `${timestamp}.${body}`, so a captured body cannot be replayed with a fresh timestamp. */
export const signCallbackBody = async (input: {
  secret: string
  timestamp: string
  body: string
}): Promise<string> => {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(input.secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  )
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`${input.timestamp}.${input.body}`),
  )
  return `sha256=${toHex(new Uint8Array(signature))}`
}

export const callbackBackoffSeconds = (attemptsSoFar: number): number =>
  Math.min(BASE_BACKOFF_SECONDS * 2 ** attemptsSoFar, MAX_BACKOFF_SECONDS)

type DeliveryOutcome = "delivered" | "retry" | "gaveUp"

const deliverOne = async (link: ConnectLinkModel): Promise<DeliveryOutcome> => {
  const event = buildCallbackEvent(link)
  let secret: string | null | undefined
  try {
    secret = await connectLinkService.readCallbackSecret(link)
  } catch (err) {
    logger.error({ err, linkId: link.id }, "connect link secret unreadable")
    return "gaveUp"
  }
  if (!(event && link.callbackUrl && secret)) {
    logger.warn(
      { linkId: link.id },
      "connect link callback missing event, url or secret; giving up",
    )
    return "gaveUp"
  }
  let ok = false
  try {
    const safety = await checkSsrfSafety(link.callbackUrl)
    const address = safety.unsafe ? undefined : safety.resolvedIps[0]
    if (!address) {
      // The guard answers "unsafe" for a blocked address and for a transient
      // lookup failure alike, so retry with backoff: a blocked host is never
      // POSTed to, and a one-off DNS outage must not drop the terminal event.
      logger.warn(
        { linkId: link.id, attempts: link.callbackAttempts },
        "connect link callback blocked by SSRF guard or unresolved; will retry",
      )
      return "retry"
    }
    const body = JSON.stringify(event)
    const timestamp = String(Math.floor(Date.now() / 1000))
    const { status } = await pinnedPost({
      address,
      url: link.callbackUrl,
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        "content-type": "application/json",
        "x-chatbotx-event-id": event.eventId,
        "x-chatbotx-timestamp": timestamp,
        "x-chatbotx-signature": await signCallbackBody({
          secret,
          timestamp,
          body,
        }),
      },
    })
    ok = status >= 200 && status < 300
    if (!ok) {
      logger.warn(
        { linkId: link.id, status, attempts: link.callbackAttempts },
        "connect link callback endpoint returned a non-2xx status",
      )
    }
  } catch (err) {
    logger.warn(
      { err, linkId: link.id, attempts: link.callbackAttempts },
      "connect link callback delivery failed",
    )
  }
  return ok ? "delivered" : "retry"
}

/**
 * Delivers every callback that is due. Runs per scanner tick: rows are
 * claimed with a lease (`SKIP LOCKED`), so two workers never post one event at
 * once, and failures back off exponentially until `CALLBACK_MAX_ATTEMPTS`.
 * `isBlocked` lets the worker skip a frozen workspace (a bare return — the
 * row is retried once the lease lapses).
 */
export const deliverDueConnectLinkCallbacks = async (input: {
  isBlocked?: (workspaceId: string) => Promise<boolean>
}): Promise<{ delivered: number; retried: number; gaveUp: number }> => {
  const claimed = await connectLinkRepository.claimDueCallbacks({
    limit: CLAIM_LIMIT,
    leaseSeconds: LEASE_SECONDS,
  })
  const totals = { delivered: 0, retried: 0, gaveUp: 0 }
  for (const link of claimed) {
    try {
      if (await input.isBlocked?.(link.workspaceId)) {
        continue
      }
      // Deliveries run one after another; keep this row's claim alive.
      await connectLinkRepository.extendCallbackLease({
        id: link.id,
        leaseSeconds: LEASE_SECONDS,
      })
      const outcome = await deliverOne(link)
      if (outcome === "delivered") {
        await connectLinkRepository.markCallbackDelivered({ id: link.id })
        totals.delivered += 1
        continue
      }
      const attempts = link.callbackAttempts + 1
      const giveUp = outcome === "gaveUp" || attempts >= CALLBACK_MAX_ATTEMPTS
      await connectLinkRepository.recordCallbackFailure({
        id: link.id,
        retryInSeconds: callbackBackoffSeconds(attempts),
        giveUp,
      })
      if (giveUp) {
        logger.error(
          { linkId: link.id, attempts, outcome },
          "connect link callback given up",
        )
      }
      totals[giveUp ? "gaveUp" : "retried"] += 1
    } catch (err) {
      // One bad row must not block the rest of the batch.
      logger.error(
        { err, linkId: link.id },
        "connect link callback delivery crashed",
      )
      try {
        await connectLinkRepository.recordCallbackFailure({
          id: link.id,
          retryInSeconds: callbackBackoffSeconds(link.callbackAttempts + 1),
          giveUp: link.callbackAttempts + 1 >= CALLBACK_MAX_ATTEMPTS,
        })
      } catch (recordErr) {
        logger.error(
          { err: recordErr, linkId: link.id },
          "connect link callback failure could not be recorded",
        )
      }
      totals.retried += 1
    }
  }
  return totals
}

/** Records expiry once per link (which also queues its callback) and drops links past retention. */
export const sweepConnectLinks = async (): Promise<{
  expired: number
  purged: number
}> => {
  const due = await connectLinkRepository.listExpiredUnrecorded({
    limit: EXPIRY_BATCH,
  })
  let expired = 0
  let failed = 0
  for (const link of due) {
    // One poison row must not stall the rest of the sweep or the purge.
    try {
      if (await connectLinkRepository.recordExpiry({ id: link.id })) {
        expired += 1
      }
    } catch (err) {
      failed += 1
      logger.error({ err, linkId: link.id }, "connect link expiry failed")
    }
  }
  const purged = await connectLinkRepository.purgeFinished({
    olderThanDays: RETENTION_DAYS,
    limit: PURGE_LIMIT,
  })
  if (failed > 0) {
    logger.warn({ failed, expired }, "connect link sweep had failures")
  }
  return { expired, purged }
}
