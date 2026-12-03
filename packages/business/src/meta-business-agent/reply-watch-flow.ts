import { contactInboxRepository } from "@chatbotx.io/database/repositories"
import type { ContactInboxModel } from "@chatbotx.io/database/types"
import { logger } from "../logger"
import { ownerEvidenceOf } from "../thread-control/owner-evidence"
import { canReplayAfterAutoTake } from "../thread-control/thread-recovery"
import {
  type AutoTakeReason,
  type RoutingRefreshPorts,
  resolveAutoTake,
} from "./auto-take"
import {
  readReplyMonitoring,
  readStandbyDeliveryMonitoring,
} from "./reply-monitoring"
import {
  armReplyWatch,
  clearWatchForGeneration,
  evaluateLocalArming,
  isMonitoringAvailable,
  isTestOnlyAudience,
  type ReplyWatchArmingVerdict,
  settleWatchFlagged,
} from "./reply-watch"
import { type MetaBusinessAgentRequest, requireTarget } from "./runtime"
import { metaBusinessAgentService } from "./service"
import type { AudienceReading } from "./status"
import {
  loadTestEligibility,
  loadTestEligibilityOrThrow,
} from "./test-eligibility"

/**
 * The two ends of the reply watch that need Meta's state: arming it when a
 * customer outside the test list wrote (per burst, not per message), and the
 * 5 minute job that decides. Kept apart from `reply-watch.ts` (pure rules and CAS
 * transitions) because they read the agent's status, which imports half the
 * module.
 */

type ArmDueInput = {
  contactInbox: ContactInboxModel
  /** What the number answers right now, as the caller just read it (the flow does not read it again). */
  audience: AudienceReading
  /** The first unanswered inbound: the message a take replays. */
  messageId: string
  /** The provider's time of that inbound. */
  messageAt: Date
  /** The refresh queued when the stored routing snapshot disagrees with the standby delivery. */
  ports: Pick<RoutingRefreshPorts, "queueRoutingRefresh">
  now?: Date
}

type ArmDueResult = {
  verdict: ReplyWatchArmingVerdict
  /** Set only when armed: the generation for the job id `mba-reply-watch-<contactInboxId>-<gen>`. */
  generation: number | null
  /** Set only when armed: the reply watermark the arm overwrote. */
  previousReplyAt: Date | null
}

/**
 * Called for a standby delivery of a customer message. A thread that already
 * has a `pending` watch costs nothing (decided on the row in hand). Otherwise,
 * with the audience the caller read (the cached status), it reads in this order
 * and stops at the first that fails: reply monitoring, and only then the
 * customer against the test list (one Meta read). The standby delivery is itself the proof of reply
 * monitoring (`readStandbyDeliveryMonitoring`), so a stale stored routing
 * snapshot does not stop the watch; it only queues a refresh.
 */
export const armReplyWatchForStandbyMessage = async (
  request: MetaBusinessAgentRequest,
  input: ArmDueInput,
): Promise<ArmDueResult> => {
  const { contactInbox } = input
  const now = input.now ?? new Date()
  // Local rules first (a settled watch inside its window is the same burst): no read for them.
  const localVerdict = evaluateLocalArming({
    outcome: contactInbox.aiReplyWatchOutcome ?? null,
    since: contactInbox.aiReplyWatchSince
      ? new Date(contactInbox.aiReplyWatchSince)
      : null,
    messageAt: input.messageAt,
  })
  if (localVerdict) {
    return { verdict: localVerdict, generation: null, previousReplyAt: null }
  }
  const { audience } = input
  if (!isTestOnlyAudience(audience)) {
    return { verdict: "notTestOnly", generation: null, previousReplyAt: null }
  }
  // One lookup of the number for both reads below.
  const target = await requireTarget(request)
  const monitoring = await readStandbyDeliveryMonitoring(
    request,
    input.ports,
    now,
    target,
  )
  if (!isMonitoringAvailable(monitoring)) {
    return {
      verdict: "monitoringUnavailable",
      generation: null,
      previousReplyAt: null,
    }
  }
  const eligibility = await loadTestEligibility(request, contactInbox, target)
  return await armReplyWatch({
    workspaceId: request.workspaceId,
    contactInbox,
    messageId: input.messageId,
    messageAt: input.messageAt,
    audience,
    eligibility,
    monitoring,
  })
}

const REPLY_WATCH_JOB_ACTIONS = [
  "stale",
  "cleared",
  "take",
  "resume",
  "replay",
  "flagged",
] as const
export type ReplyWatchJobAction = (typeof REPLY_WATCH_JOB_ACTIONS)[number]

export type ReplyWatchJobReason =
  | AutoTakeReason
  | "staleGeneration"
  | "threadOwned"
  | "notTestOnly"
  | "monitoringUnavailable"
  | "notExcluded"
  | "readFailed"
  | "takeAlreadyDone"
  | "settledBeforeReplay"

/** What the 5 minute job must do next; only `take` leaves work for the worker. */
export type ReplyWatchJobOutcome = {
  action: ReplyWatchJobAction
  reason: ReplyWatchJobReason
  /** `take`: the thread version the take starts from. */
  threadControlUpdatedAt: Date | null
}

const outcome = (
  action: ReplyWatchJobAction,
  reason: ReplyWatchJobReason,
  row: ContactInboxModel | null = null,
): ReplyWatchJobOutcome => ({
  action,
  reason,
  threadControlUpdatedAt:
    action === "take" || action === "resume"
      ? (row?.threadControlUpdatedAt ?? null)
      : null,
})

const isOwnTestOnlyTake = (row: ContactInboxModel): boolean =>
  row.threadRecovery?.recoveryReason === "testOnlyNoReply" &&
  canReplayAfterAutoTake({
    state: "owned",
    lastEvent: row.threadControlLastEvent ?? null,
    recovery: row.threadRecovery ?? null,
  })

type RunJobInput = {
  contactInboxId: string
  /** The generation in the job id; a job of another generation is stale. */
  generation: number
  /**
   * True on the job's last attempt (BullMQ `attemptsMade + 1 >= attempts`). A
   * read that fails then settles the watch `flagged` instead of rethrowing: a
   * failed job is kept, so nothing would ever enqueue it again and the watch
   * would stay `pending` forever.
   */
  isFinalAttempt?: boolean
  now?: Date
}

/**
 * The reads that decide whether the watch still applies. Any read that fails
 * throws (the queue retries); a list that cannot be read is NOT "no longer
 * eligible".
 */
const readWatchConditions = async (
  request: MetaBusinessAgentRequest,
  row: ContactInboxModel,
  now: Date,
): Promise<ReplyWatchJobReason | null> => {
  const audience = await metaBusinessAgentService.readAudienceNow(request)
  if (audience === "unknown") {
    throw new Error("The agent's audience could not be read; retrying")
  }
  if (!isTestOnlyAudience(audience)) {
    return "notTestOnly"
  }
  const armedSince = row.aiReplyWatchSince
    ? new Date(row.aiReplyWatchSince)
    : null
  if ((await readReplyMonitoring(request, now, armedSince)) !== "available") {
    return "monitoringUnavailable"
  }
  if ((await loadTestEligibilityOrThrow(request, row)) !== "excluded") {
    return "notExcluded"
  }
  return null
}

/**
 * The 5 minute job. A `pending` watch of this exact generation means no
 * qualifying reply cleared it. The job then:
 * 1. goes stale (no change) for another generation or a settled watch;
 * 2. clears the watch when test-only, the customer's exclusion or monitoring no
 *    longer hold, or the thread is owned by us already;
 * 3. otherwise applies the owner-evidence rule and the routing gate: `take` or
 *    `flagged` (already settled here).
 * On `resume` (a previous attempt already took the thread) the worker skips the
 * take and goes straight to `settleWatchAutoTaken`, then replays (or settles
 * `flagged` when it has no replay payload).
 * On `take` the worker takes the thread, then calls `settleWatchAutoTaken` BEFORE
 * the replay and replays only when it answers true: a qualifying reply that
 * landed meanwhile cleared the watch (generation + 1), and the customer was
 * already answered.
 * A read that fails throws so the queue retries; on `isFinalAttempt` the watch is
 * settled `flagged` instead.
 */
export const runReplyWatchJob = async (
  request: MetaBusinessAgentRequest,
  ports: RoutingRefreshPorts,
  input: RunJobInput,
): Promise<ReplyWatchJobOutcome> => {
  const { workspaceId } = request
  const row = await contactInboxRepository.findModelByIdForWorkspace({
    id: input.contactInboxId,
    workspaceId,
  })
  // An earlier attempt of THIS generation settled `autoTaken` and died (crash,
  // stalled job) before its replay was queued: the replay is queued again,
  // under its deterministic job id, so it cannot double.
  if (
    row?.aiReplyWatchOutcome === "autoTaken" &&
    row.aiReplyWatchGeneration === input.generation
  ) {
    return outcome("replay", "settledBeforeReplay", row)
  }
  if (
    row?.aiReplyWatchOutcome !== "pending" ||
    row.aiReplyWatchGeneration !== input.generation
  ) {
    return outcome("stale", "staleGeneration")
  }
  const scope = {
    workspaceId,
    contactInboxId: row.id,
    generation: input.generation,
  }
  if (row.threadControlState === "owned") {
    // An earlier attempt took the thread and died before `settleWatchAutoTaken`: the
    // thread carries OUR automatic take for this watch, so the work resumes
    // (settle, then replay or flag) instead of being dropped as "already owned".
    if (isOwnTestOnlyTake(row)) {
      return outcome("resume", "takeAlreadyDone", row)
    }
    await clearWatchForGeneration(scope)
    return outcome("cleared", "threadOwned")
  }
  const now = input.now ?? new Date()
  let stopReason: ReplyWatchJobReason | null
  try {
    stopReason = await readWatchConditions(request, row, now)
  } catch (err) {
    if (!input.isFinalAttempt) {
      throw err
    }
    logger.warn(
      { err, contactInboxId: row.id },
      "Reply watch could not read its conditions on the last attempt; flagging it",
    )
    await settleWatchFlagged(scope)
    return outcome("flagged", "readFailed")
  }
  if (stopReason) {
    await clearWatchForGeneration(scope)
    return outcome("cleared", stopReason)
  }
  const resolution = await resolveAutoTake({
    request,
    ports,
    evidence: ownerEvidenceOf(row),
    customerMessageAt: row.lastIncomingMessageAt
      ? new Date(row.lastIncomingMessageAt)
      : (row.aiReplyWatchSince ?? now),
    now,
  })
  if (resolution.take) {
    return outcome("take", resolution.reason, row)
  }
  await settleWatchFlagged(scope)
  return outcome("flagged", resolution.reason)
}

/**
 * True while the watch of this generation is still `pending`. The job reads the
 * watch at its start, then spends seconds on Meta reads; a reply that lands in
 * that window clears the watch without touching the thread version, so the take
 * re-asks right before it runs.
 */
export const isWatchStillPending = async (input: {
  workspaceId: string
  contactInboxId: string
  generation: number
}): Promise<boolean> => {
  const row = await contactInboxRepository.findModelByIdForWorkspace({
    id: input.contactInboxId,
    workspaceId: input.workspaceId,
  })
  return (
    row?.aiReplyWatchOutcome === "pending" &&
    row.aiReplyWatchGeneration === input.generation
  )
}
