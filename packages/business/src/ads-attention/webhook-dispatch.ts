import {
  type DatabaseClient,
  db,
  isLockTimeoutError,
  isStatementTimeoutError,
  toLoggableDatabaseError,
} from "@chatbotx.io/database/client"
import {
  WEBHOOK_ATTENTION_SUMMARY_EVENT_TYPE,
  WEBHOOK_DELIVERY_EVENT_TYPE_BY_ATTENTION_TRANSITION,
} from "@chatbotx.io/database/partials"
import {
  type AdsAttentionWindowCursor,
  adsAttentionWebhookRepository,
  recordWebhookDeliveries,
  type WebhookDeliveryScope,
  workspaceRepository,
} from "@chatbotx.io/database/repositories"
import {
  setLocalLockTimeout,
  setLocalStatementTimeout,
  setLocalTransactionTimeout,
} from "@chatbotx.io/database/statement-timeout"
import type {
  AdsAttentionEventModel,
  AdsAttentionWebhookSummaryModel,
} from "@chatbotx.io/database/types"
import { cacheConnections } from "@chatbotx.io/redis"
import { enqueueWebhookDeliveries } from "@chatbotx.io/worker-config"
import { logger } from "../logger"
import { withBlockedOwnerGuard } from "../workspace-lifecycle/with-blocked-owner-guard"
import { isAdsAttentionWebhooksEnabled } from "./keys"
import {
  ADS_ATTENTION_SUMMARY_SAMPLE_SIZE,
  type AdsAttentionEventPayload,
  buildAdsAttentionEventId,
  buildAdsAttentionEventPayload,
  buildAdsAttentionSummaryPayload,
} from "./webhook-payload"

/*
 * Turns the attention outbox into webhook deliveries (plan §5 PR 2, phase E).
 * One outbox row is handed off in one transaction: the row lock is the lease,
 * and the deliveries, summary members and `dispatchedAt` commit together, so
 * a crash hands off nothing and a row is never handed off twice. The existing
 * `WebhookDelivery` pipeline then signs, sends, retries and keeps the history;
 * no HTTP happens here. Storms: per webhook and ad account, at most
 * `INDIVIDUAL_OPENINGS_PER_WINDOW` openings go out alone per 5-minute window;
 * the rest, and child openings an open account-level item hides, become
 * members of one `attention_summary` sent when the window ends.
 */

/** A run (every 15 s) stops starting work after this long. */
export const DISPATCH_RUN_BUDGET_MS = 10_000
/** Of which the seal step may use this much first. */
export const SEAL_STEP_BUDGET_MS = 3000
/** Workspaces taken per round of the loose due scan. */
export const WORKSPACES_PER_ROUND = 50
/** Outbox rows handed off per workspace visit before the next workspace's turn. */
export const EVENTS_PER_WORKSPACE_VISIT = 20
/** Openings one webhook receives alone per ad account and window; the rest go into the summary. */
export const INDIVIDUAL_OPENINGS_PER_WINDOW = 20
/** Windows examined per seal page. */
const SEAL_PAGE_SIZE = 50
/** Backoff of a failed hand-off: 5 s doubling to 1 hour, with jitter; the row is kept however long it fails. */
const RETRY_BASE_MS = 5000
const RETRY_MAX_MS = 60 * 60 * 1000
/** A resolution waits this long for its opening to be handed off first. */
const OPENING_WAIT_MS = 5000
/** A row whose window was sealed while it was being handed off retries in the next window. */
const SEALED_WINDOW_RETRY_MS = 1000
/** A frozen workspace's due rows are looked at again after this long (no attempt spent). */
const FROZEN_RECHECK_MS = 5 * 60 * 1000
const FROZEN_DEFER_LIMIT = 500
/** Fairness only: where the next run's due scan starts (best effort; losing it restarts at the first workspace). */
const WORKSPACE_CURSOR_KEY = "ads-attention:webhook-dispatch:workspace-cursor"

export type AdsAttentionDispatchCounts = {
  recorded: number
  deliveries: number
  summarized: number
  noSubscribers: number
  waiting: number
  failed: number
  frozenWorkspaces: number
  sealed: number
  emptyWindows: number
}

class SealedWindowError extends Error {
  constructor() {
    super("The storm window was sealed during the hand-off")
  }
}

const emptyCounts = (): AdsAttentionDispatchCounts => ({
  recorded: 0,
  deliveries: 0,
  summarized: 0,
  noSubscribers: 0,
  waiting: 0,
  failed: 0,
  frozenWorkspaces: 0,
  sealed: 0,
  emptyWindows: 0,
})

/** The bounds of every dispatch transaction (each wait, and their sum). */
async function boundTransaction(tx: DatabaseClient): Promise<void> {
  await setLocalStatementTimeout(tx, "5s")
  await setLocalLockTimeout(tx, "2s")
  await setLocalTransactionTimeout(tx, "10s")
}

/** A failure code kept on the row (never a message): support evidence. */
const toErrorCode = (error: unknown): string => {
  if (isStatementTimeoutError(error)) {
    return "statementTimeout"
  }
  if (isLockTimeoutError(error)) {
    return "lockTimeout"
  }
  return "handOffFailed"
}

/** 5 s doubling per attempt to 1 hour, +-20 % jitter. */
export const retryDelayMs = (attempts: number, random = Math.random): number =>
  Math.round(
    Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(attempts, 20)) *
      (0.8 + random() * 0.4),
  )

/**
 * The webhooks the row goes to: the recipients frozen on it when the
 * transition was written (condition edits since then change nothing), minus
 * webhooks since deleted, turned off or disabled.
 */
async function listRecipients(
  event: AdsAttentionEventModel,
  tx: DatabaseClient,
): Promise<string[]> {
  return await adsAttentionWebhookRepository.listDeliverableWebhookIds(
    { workspaceId: event.workspaceId, webhookIds: event.recipientWebhookIds },
    tx,
  )
}

/** Locks the recipient's current window; a sealed one aborts the hand-off (retried in the next window). */
async function lockOpenWindow(
  event: AdsAttentionEventModel,
  webhookId: string,
  tx: DatabaseClient,
) {
  const window = await adsAttentionWebhookRepository.lockCurrentWindow(
    {
      workspaceId: event.workspaceId,
      webhookId,
      network: event.network,
      adAccountKey: event.adAccountKey,
    },
    tx,
  )
  if (window.isSealed) {
    throw new SealedWindowError()
  }
  return window
}

/**
 * Routes the row to each recipient (in webhook id order, the window lock
 * order) and returns the webhooks that get it alone; the others get a summary
 * member. An opening hidden by an open parent item, or past the window's
 * individual limit, is summarized; a resolution follows its opening.
 */
async function routeToRecipients(
  event: AdsAttentionEventModel,
  payload: AdsAttentionEventPayload,
  webhookIds: string[],
  tx: DatabaseClient,
): Promise<{ individualWebhookIds: string[]; summarizedCount: number }> {
  const individualWebhookIds: string[] = []
  let summarizedCount = 0
  const summarizedOpenings =
    event.transition === "resolved"
      ? await adsAttentionWebhookRepository.listSummarizedOpenings(
          { episodeId: event.episodeId, webhookIds },
          tx,
        )
      : new Set<string>()
  for (const webhookId of webhookIds) {
    if (event.transition === "resolved" && !summarizedOpenings.has(webhookId)) {
      individualWebhookIds.push(webhookId)
      continue
    }
    const window = await lockOpenWindow(event, webhookId, tx)
    let reason: "parent" | "limit" | "opening" | null = null
    if (event.transition === "resolved") {
      reason = "opening"
    } else if (event.suppressedByEpisodeId !== null) {
      reason = "parent"
    } else if (window.individualCount >= INDIVIDUAL_OPENINGS_PER_WINDOW) {
      reason = "limit"
    }
    if (reason === null) {
      await adsAttentionWebhookRepository.countIndividualOpening(window.id, tx)
      individualWebhookIds.push(webhookId)
      continue
    }
    await adsAttentionWebhookRepository.addSummaryMember(
      {
        workspaceId: event.workspaceId,
        webhookId,
        summaryId: window.id,
        eventId: event.id,
        episodeId: event.episodeId,
        transition: event.transition,
        kind: event.kind,
        reason,
        parentEpisodeId:
          reason === "parent" ? event.suppressedByEpisodeId : null,
        payload,
      },
      tx,
    )
    summarizedCount += 1
  }
  return { individualWebhookIds, summarizedCount }
}

type HandOffResult =
  | { kind: "none" }
  | { kind: "purging" }
  | { kind: "waiting" }
  | { kind: "noSubscribers" }
  | {
      kind: "recorded"
      deliveries: WebhookDeliveryScope[]
      summarizedCount: number
    }

/** Hands off the workspace's next due row in one transaction; `onLocked` learns its id and attempts (for the backoff). */
async function handOffNextEvent(
  workspaceId: string,
  onLocked: (event: Pick<AdsAttentionEventModel, "id" | "attempts">) => void,
): Promise<HandOffResult> {
  return await db.transaction(async (tx): Promise<HandOffResult> => {
    await boundTransaction(tx)
    if (
      !(await workspaceRepository.lockWorkspaceForChildWrite(
        { workspaceId },
        tx,
      ))
    ) {
      return { kind: "purging" }
    }
    const event = await adsAttentionWebhookRepository.lockNextDueEvent(
      workspaceId,
      tx,
    )
    if (!event) {
      return { kind: "none" }
    }
    onLocked(event)
    if (
      event.transition === "resolved" &&
      (await adsAttentionWebhookRepository.findUndispatchedOpening(
        event.episodeId,
        tx,
      ))
    ) {
      await adsAttentionWebhookRepository.deferEvent(
        { id: event.id, delayMs: OPENING_WAIT_MS, errorCode: null },
        tx,
      )
      return { kind: "waiting" }
    }
    const recipients = await listRecipients(event, tx)
    if (recipients.length === 0) {
      await adsAttentionWebhookRepository.markDispatched(
        { id: event.id, outcome: "noSubscribers" },
        tx,
      )
      return { kind: "noSubscribers" }
    }
    const payload = buildAdsAttentionEventPayload(event)
    const { individualWebhookIds, summarizedCount } = await routeToRecipients(
      event,
      payload,
      recipients,
      tx,
    )
    const recorded =
      individualWebhookIds.length > 0
        ? await recordWebhookDeliveries(
            {
              eventId: buildAdsAttentionEventId(event),
              eventType:
                WEBHOOK_DELIVERY_EVENT_TYPE_BY_ATTENTION_TRANSITION[
                  event.transition
                ],
              payload,
              webhookIds: individualWebhookIds,
              workspaceId,
            },
            tx,
          )
        : []
    await adsAttentionWebhookRepository.markDispatched(
      { id: event.id, outcome: "recorded" },
      tx,
    )
    return {
      kind: "recorded",
      deliveries: recorded.map((delivery) => ({ ...delivery, workspaceId })),
      summarizedCount,
    }
  })
}

/** Wakes the delivery queue after commit; a failure only warns (the delivery sweeper sends the rows). */
async function enqueueAfterCommit(
  deliveries: WebhookDeliveryScope[],
  workspaceId: string,
): Promise<void> {
  if (deliveries.length === 0) {
    return
  }
  try {
    await enqueueWebhookDeliveries(deliveries)
  } catch (err) {
    logger.warn(
      { err, workspaceId },
      "Could not queue attention webhook deliveries; the sweeper will deliver them",
    )
  }
}

/** One workspace visit: up to `EVENTS_PER_WORKSPACE_VISIT` rows, each in its own transaction. True when it handed off or deferred any. */
async function visitWorkspace(
  workspaceId: string,
  deadline: number,
  counts: AdsAttentionDispatchCounts,
): Promise<boolean> {
  const isAllowed = await withBlockedOwnerGuard(workspaceId, async () => true)
  if (!isAllowed) {
    counts.frozenWorkspaces += 1
    await adsAttentionWebhookRepository.deferWorkspaceEvents({
      workspaceId,
      delayMs: FROZEN_RECHECK_MS,
      limit: FROZEN_DEFER_LIMIT,
    })
    return true
  }
  let isProgressing = false
  for (
    let handled = 0;
    handled < EVENTS_PER_WORKSPACE_VISIT &&
    Date.now() < deadline &&
    isAdsAttentionWebhooksEnabled();
    handled += 1
  ) {
    // Set by the transaction once it holds a row: what a failure backs off.
    const locked: {
      event: Pick<AdsAttentionEventModel, "id" | "attempts"> | null
    } = { event: null }
    try {
      const result = await handOffNextEvent(workspaceId, (event) => {
        locked.event = event
      })
      if (result.kind === "none" || result.kind === "purging") {
        break
      }
      isProgressing = true
      if (result.kind === "recorded") {
        counts.recorded += 1
        counts.deliveries += result.deliveries.length
        counts.summarized += result.summarizedCount
        await enqueueAfterCommit(result.deliveries, workspaceId)
      } else if (result.kind === "noSubscribers") {
        counts.noSubscribers += 1
      } else {
        counts.waiting += 1
      }
    } catch (err) {
      const failedEvent = locked.event
      if (!failedEvent) {
        logger.warn(
          { err: toLoggableDatabaseError(err), workspaceId },
          "Could not lock an attention outbox row; the next run retries",
        )
        break
      }
      isProgressing = true
      const isSealedWindow = err instanceof SealedWindowError
      if (isSealedWindow) {
        counts.waiting += 1
      } else {
        counts.failed += 1
        logger.warn(
          {
            err: toLoggableDatabaseError(err),
            workspaceId,
            eventId: failedEvent.id,
          },
          "Handing an attention transition to webhooks failed; it is retried",
        )
      }
      await adsAttentionWebhookRepository.deferEvent({
        id: failedEvent.id,
        delayMs: isSealedWindow
          ? SEALED_WINDOW_RETRY_MS
          : retryDelayMs(failedEvent.attempts),
        errorCode: isSealedWindow ? null : toErrorCode(err),
      })
    }
  }
  return isProgressing
}

async function readWorkspaceCursor(): Promise<string | null> {
  try {
    const redis = await cacheConnections.useExisting()
    return await redis.get(WORKSPACE_CURSOR_KEY)
  } catch (err) {
    logger.warn({ err }, "Could not read the attention dispatch cursor")
    return null
  }
}

async function saveWorkspaceCursor(cursor: string | null): Promise<void> {
  try {
    const redis = await cacheConnections.useExisting()
    if (cursor === null) {
      await redis.del(WORKSPACE_CURSOR_KEY)
    } else {
      await redis.set(WORKSPACE_CURSOR_KEY, cursor)
    }
  } catch (err) {
    logger.warn({ err }, "Could not save the attention dispatch cursor")
  }
}

/**
 * Rounds over the workspaces with due rows, in id order from where the last
 * run stopped and wrapping around, each visit bounded; stops at the deadline
 * or when a whole pass made no progress.
 */
async function dispatchDueEvents(
  deadline: number,
  counts: AdsAttentionDispatchCounts,
): Promise<void> {
  let cursor = await readWorkspaceCursor()
  let hasWrapped = cursor === null
  let isPassProgressing = false
  while (Date.now() < deadline && isAdsAttentionWebhooksEnabled()) {
    const workspaceIds = await adsAttentionWebhookRepository.listDueWorkspaces({
      afterWorkspaceId: cursor,
      limit: WORKSPACES_PER_ROUND,
    })
    if (workspaceIds.length === 0) {
      if (hasWrapped && !isPassProgressing) {
        break
      }
      cursor = null
      hasWrapped = true
      isPassProgressing = false
      continue
    }
    for (const workspaceId of workspaceIds) {
      if (Date.now() >= deadline) {
        break
      }
      if (await visitWorkspace(workspaceId, deadline, counts)) {
        isPassProgressing = true
      }
      cursor = workspaceId
    }
  }
  await saveWorkspaceCursor(cursor)
}

/** Seals one ended window in one transaction: a summary delivery when it has members, else deleted. */
async function sealWindow(
  windowRef: Pick<AdsAttentionWebhookSummaryModel, "id" | "workspaceId">,
): Promise<"sealed" | "empty" | "skipped"> {
  const result = await db.transaction(async (tx) => {
    await boundTransaction(tx)
    if (
      !(await workspaceRepository.lockWorkspaceForChildWrite(
        { workspaceId: windowRef.workspaceId },
        tx,
      ))
    ) {
      return { kind: "skipped" as const }
    }
    const window = await adsAttentionWebhookRepository.lockWindowToSeal(
      windowRef.id,
      tx,
    )
    if (!window) {
      return { kind: "skipped" as const }
    }
    if (window.memberCount === 0) {
      await adsAttentionWebhookRepository.deleteEmptyWindow(window.id, tx)
      return { kind: "empty" as const }
    }
    const samples = await adsAttentionWebhookRepository.listSampleMemberEvents(
      { summaryId: window.id, limit: ADS_ATTENTION_SUMMARY_SAMPLE_SIZE },
      tx,
    )
    const payload = buildAdsAttentionSummaryPayload(
      window,
      samples.map((sample) =>
        buildAdsAttentionEventId({
          id: sample.eventId,
          transition: sample.transition,
        }),
      ),
    )
    const recorded = await recordWebhookDeliveries(
      {
        eventId: payload.event_id,
        eventType: WEBHOOK_ATTENTION_SUMMARY_EVENT_TYPE,
        payload,
        webhookIds: [window.webhookId],
        workspaceId: window.workspaceId,
      },
      tx,
    )
    await adsAttentionWebhookRepository.sealWindow(
      { id: window.id, payload },
      tx,
    )
    return {
      kind: "sealed" as const,
      deliveries: recorded.map((delivery) => ({
        ...delivery,
        workspaceId: window.workspaceId,
      })),
    }
  })
  if (result.kind === "sealed") {
    await enqueueAfterCommit(result.deliveries, windowRef.workspaceId)
  }
  return result.kind
}

/**
 * Seals the windows past their end, oldest first, until the deadline. A
 * frozen workspace's windows are left unsealed (looked at again next run); a
 * window that fails is logged and retried next run.
 */
async function sealEndedWindows(
  deadline: number,
  counts: AdsAttentionDispatchCounts,
): Promise<void> {
  const frozenWorkspaces = new Set<string>()
  const allowedWorkspaces = new Set<string>()
  let after: AdsAttentionWindowCursor | null = null
  while (Date.now() < deadline) {
    const page = await adsAttentionWebhookRepository.listWindowsToSeal({
      after,
      limit: SEAL_PAGE_SIZE,
    })
    for (const window of page) {
      if (Date.now() >= deadline) {
        return
      }
      after = { windowEnd: window.windowEnd, id: window.id }
      if (frozenWorkspaces.has(window.workspaceId)) {
        continue
      }
      if (!allowedWorkspaces.has(window.workspaceId)) {
        const isAllowed = await withBlockedOwnerGuard(
          window.workspaceId,
          async () => true,
        )
        if (!isAllowed) {
          frozenWorkspaces.add(window.workspaceId)
          continue
        }
        allowedWorkspaces.add(window.workspaceId)
      }
      try {
        const outcome = await sealWindow(window)
        if (outcome === "sealed") {
          counts.sealed += 1
        } else if (outcome === "empty") {
          counts.emptyWindows += 1
        }
      } catch (err) {
        counts.failed += 1
        logger.warn(
          {
            err: toLoggableDatabaseError(err),
            workspaceId: window.workspaceId,
            summaryId: window.id,
          },
          "Sealing an attention summary failed; the next run retries",
        )
      }
    }
    if (page.length < SEAL_PAGE_SIZE) {
      return
    }
  }
}

/**
 * Every 15 seconds: seals ended storm windows, then hands due outbox rows to
 * webhooks, fairly across workspaces, within `DISPATCH_RUN_BUDGET_MS`. Does
 * nothing while `ADS_ATTENTION_WEBHOOKS_ENABLED=false` (the backlog waits).
 */
export async function dispatchAdsAttentionWebhooks(
  now: number = Date.now(),
): Promise<AdsAttentionDispatchCounts> {
  const counts = emptyCounts()
  if (!isAdsAttentionWebhooksEnabled()) {
    logger.info("Ads attention webhooks are paused; the outbox waits")
    return counts
  }
  const deadline = now + DISPATCH_RUN_BUDGET_MS
  await sealEndedWindows(Math.min(deadline, now + SEAL_STEP_BUDGET_MS), counts)
  await dispatchDueEvents(deadline, counts)
  if (Object.values(counts).some((count) => count > 0)) {
    logger.info(counts, "Ads attention webhook dispatch finished")
  }
  return counts
}
