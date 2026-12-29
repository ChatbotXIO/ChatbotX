import { connectLinkRepository } from "@chatbotx.io/database/repositories"
import type { ConnectLinkModel } from "@chatbotx.io/database/types"
import { connectLinkBundleService } from "../connect-link-bundle"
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
// Wait after the first failed attempt; doubles per attempt (60 s … 3840 s over the 7 retries).
const BASE_BACKOFF_SECONDS = 60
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

/** One terminal event per link; `eventId` and `occurredAt` (the stored consume / expiry time) are both stable across retries. */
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

/** `attempts` is the number of attempts made so far, this failure included (>= 1). */
export const callbackBackoffSeconds = (attempts: number): number =>
  Math.min(
    BASE_BACKOFF_SECONDS * 2 ** (Math.max(attempts, 1) - 1),
    MAX_BACKOFF_SECONDS,
  )

type DeliveryOutcome =
  | { kind: "delivered" }
  | { kind: "retry" | "gaveUp"; error: string }

/** The endpoint says the URL is gone for good: more attempts cannot succeed. */
const PERMANENT_FAILURE_STATUSES = new Set([404, 410])

const deliverOne = async (link: ConnectLinkModel): Promise<DeliveryOutcome> => {
  const event = buildCallbackEvent(link)
  let secret: string | null | undefined
  try {
    secret = await connectLinkService.readCallbackSecret(link)
  } catch (err) {
    // May be a transient key/KMS failure: retry with backoff (attempts are
    // capped by the caller) rather than dropping the terminal event.
    logger.error(
      { err, linkId: link.id },
      "connect link secret unreadable; will retry",
    )
    return { kind: "retry", error: "secret_unreadable" }
  }
  if (!(event && link.callbackUrl && secret)) {
    logger.warn(
      { linkId: link.id },
      "connect link callback missing event, url or secret; giving up",
    )
    return { kind: "gaveUp", error: "missing_event_url_or_secret" }
  }
  let error = "request_failed"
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
      return { kind: "retry", error: "blocked_or_unresolved" }
    }
    const body = JSON.stringify(event)
    const timestamp = String(Math.floor(Date.now() / 1000))
    const { status } = await pinnedPost({
      addresses: [address],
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
    if (status >= 200 && status < 300) {
      return { kind: "delivered" }
    }
    logger.warn(
      { linkId: link.id, status, attempts: link.callbackAttempts },
      "connect link callback endpoint returned a non-2xx status",
    )
    error = `http_${status}`
    if (PERMANENT_FAILURE_STATUSES.has(status)) {
      return { kind: "gaveUp", error }
    }
  } catch (err) {
    logger.warn(
      { err, linkId: link.id, attempts: link.callbackAttempts },
      "connect link callback delivery failed",
    )
  }
  return { kind: "retry", error }
}

const recordFailure = async (
  link: ConnectLinkModel,
  outcome: Exclude<DeliveryOutcome, { kind: "delivered" }>,
  totals: { retried: number; gaveUp: number },
): Promise<void> => {
  const attempts = link.callbackAttempts + 1
  const giveUp = outcome.kind === "gaveUp" || attempts >= CALLBACK_MAX_ATTEMPTS
  await connectLinkRepository.recordCallbackFailure({
    id: link.id,
    retryInSeconds: callbackBackoffSeconds(attempts),
    giveUp,
    error: outcome.error,
  })
  if (giveUp) {
    logger.error(
      { linkId: link.id, attempts, outcome },
      "connect link callback given up",
    )
  }
  totals[giveUp ? "gaveUp" : "retried"] += 1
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
    // Infrastructure checks first: a failure here says nothing about the
    // agency's endpoint, so it must neither burn an attempt nor give up. The
    // row is simply picked up again once its lease lapses (invariant 15).
    let owned: boolean
    try {
      if (await input.isBlocked?.(link.workspaceId)) {
        continue
      }
      // Deliveries run one after another and a POST can take 10 s: re-claim
      // this row right before sending. If its lease already lapsed and another
      // scanner took it, skip it instead of posting the same event twice.
      owned = await connectLinkRepository.reclaimCallback({
        id: link.id,
        expectedNextAttemptAt: link.callbackNextAttemptAt ?? new Date(),
        leaseSeconds: LEASE_SECONDS,
      })
    } catch (err) {
      logger.error(
        { err, linkId: link.id },
        "connect link callback pre-delivery check failed; leaving for the next scan",
      )
      continue
    }
    if (!owned) {
      continue
    }
    try {
      const outcome = await deliverOne(link)
      if (outcome.kind === "delivered") {
        await connectLinkRepository.markCallbackDelivered({ id: link.id })
        totals.delivered += 1
        continue
      }
      await recordFailure(link, outcome, totals)
    } catch (err) {
      // One bad row must not block the rest of the batch.
      logger.error(
        { err, linkId: link.id },
        "connect link callback delivery crashed",
      )
      try {
        await recordFailure(
          link,
          { kind: "retry", error: "delivery_crashed" },
          totals,
        )
      } catch (recordErr) {
        logger.error(
          { err: recordErr, linkId: link.id },
          "connect link callback failure could not be recorded",
        )
        totals.retried += 1
      }
    }
  }
  return totals
}

/** Records expiry once per link (which also queues its callback) and drops links past retention, standing multi-channel links included. */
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
  const linksPurged = await connectLinkRepository.purgeFinished({
    olderThanDays: RETENTION_DAYS,
    limit: PURGE_LIMIT,
  })
  // Standing multi-channel links: clear the token of expired ones and drop
  // those finished past retention (their accounts and attempts first).
  const bundles = await connectLinkBundleService.sweep()
  const purged = linksPurged + bundles.purged
  if (failed > 0) {
    logger.warn({ failed, expired }, "connect link sweep had failures")
  }
  return { expired, purged }
}
