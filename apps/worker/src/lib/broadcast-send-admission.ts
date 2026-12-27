import {
  admitSend,
  type DeferredSendReason,
  releaseInFlight,
} from "@chatbotx.io/business"
import {
  BROADCAST_PAYLOAD_TYPE,
  type BroadcastMetadataPayload,
  type MetadataPayload,
} from "@chatbotx.io/flow-config"
import { createKeyThrottle } from "@chatbotx.io/utils"
import type { ChannelType } from "@chatbotx.io/utils/channel"
import {
  ChatJobAction,
  type ChatJobData,
  IntegrationJobAction,
  type IntegrationJobData,
} from "@chatbotx.io/worker-config"
import { DelayedError, type Job } from "bullmq"
import { env } from "../env"
import { isFinalAttempt } from "./job-attempts"
import { logger } from "./logger"

/** The job's broadcast metadata, or `undefined` when it is not a broadcast send. */
const broadcastMetadataOf = (
  metadata: MetadataPayload | undefined,
): BroadcastMetadataPayload | undefined =>
  metadata?.type === BROADCAST_PAYLOAD_TYPE ? metadata : undefined

/**
 * Extra random wait on top of the gate's `retryInMs`, per reason, so jobs that
 * wake at the same instant (the end of a pause, a full horizon) do not return
 * as one wave. A deferral that holds a wakeup slot needs none: its slot is its
 * own time.
 */
const DEFER_JITTER_MS: Partial<Record<DeferredSendReason, number>> = {
  paused: 5000,
  horizonFull: 2000,
}

/** The wait after Redis could not answer the gate, plus up to the same again. */
const GATE_UNAVAILABLE_RETRY_MS = 5000
const GATE_UNAVAILABLE_WARN_INTERVAL_MS = 60_000

/**
 * How one queue's job data exposes the broadcast metadata of a send the pacing
 * gate applies to. Only a broadcast send that holds a place in its inbox's
 * in-flight ledger (its metadata names `inboxId` and `channel`) is gated: live
 * traffic, strays and jobs queued with spreading off carry no claim.
 */
export type BroadcastSendJobAdapter<TData> = {
  /** The metadata of a gated send, or `undefined` for every other job. */
  metadataOf: (data: TData) => BroadcastMetadataPayload | undefined
  /** The same job data with its metadata replaced. */
  withMetadata: (data: TData, metadata: BroadcastMetadataPayload) => TData
  /**
   * Set for a gated job that holds NO in-flight place (it is a step of a send
   * the gate already admitted): it is gated only once it is later than this
   * many ms past its due time, and its place is never released. Unset: the
   * job holds a place and is always gated.
   */
  lateOnlyAfterMs?: (data: TData) => number | undefined
}

/** The broadcast's first flow dispatch on `integration`; its continuations are not gated. */
export const integrationBroadcastSendJob: BroadcastSendJobAdapter<IntegrationJobData> =
  {
    metadataOf: (data) =>
      data.type === IntegrationJobAction.sendFlow &&
      data.data.initialBroadcastDispatch === true
        ? broadcastMetadataOf(data.data.metadata)
        : undefined,
    withMetadata: (data, metadata) =>
      data.type === IntegrationJobAction.sendFlow
        ? { ...data, data: { ...data.data, metadata } }
        : data,
  }

/**
 * A broadcast send on `chat`: a template send (holds an in-flight place), or a
 * step of the admitted flow send. The parent flow job stops waiting for its
 * step after `CHAT_JOB_WAIT_TIMEOUT_MS` and then completes, releasing its
 * place; a step still queued past that point (the chat worker was down) would
 * drain unpaced, so only such a late step is gated (always at weight 1: the
 * place it belonged to is gone). The parent no longer waits for it, so it is
 * not blocked by the deferral. Known limit: a later step of the same recipient
 * that was enqueued on time is not gated and may send before the deferred one.
 */
export const chatBroadcastSendJob: BroadcastSendJobAdapter<ChatJobData> = {
  metadataOf: (data) =>
    data.type === ChatJobAction.sendMessengerTemplateMessage ||
    data.type === ChatJobAction.sendWhatsappTemplateMessage ||
    data.type === ChatJobAction.sendFlowMessage
      ? broadcastMetadataOf(data.data.metadata)
      : undefined,
  withMetadata: (data, metadata) => {
    if (data.type === ChatJobAction.sendMessengerTemplateMessage) {
      return { ...data, data: { ...data.data, metadata } }
    }
    if (data.type === ChatJobAction.sendWhatsappTemplateMessage) {
      return { ...data, data: { ...data.data, metadata } }
    }
    if (data.type === ChatJobAction.sendFlowMessage) {
      return { ...data, data: { ...data.data, metadata } }
    }
    return data
  },
  lateOnlyAfterMs: (data) =>
    data.type === ChatJobAction.sendFlowMessage
      ? env.CHAT_JOB_WAIT_TIMEOUT_MS
      : undefined,
}

type GatedMetadata = BroadcastMetadataPayload & {
  inboxId: string
  channel: ChannelType
}

const asGated = (
  metadata: BroadcastMetadataPayload | undefined,
): GatedMetadata | undefined =>
  metadata?.inboxId && metadata.channel
    ? { ...metadata, inboxId: metadata.inboxId, channel: metadata.channel }
    : undefined

const jitterMs = (maxMs: number): number => Math.floor(Math.random() * maxMs)

type DeferrableBroadcastJob<TData> = Pick<
  Job<TData>,
  | "id"
  | "data"
  | "opts"
  | "timestamp"
  | "attemptsMade"
  | "updateData"
  | "moveToDelayed"
>

/**
 * Saves the job's metadata, best effort: a queue Redis blip here must not use
 * up an attempt or lose the recipient, and the worst a missed write does is a
 * lost wakeup slot or deferral count.
 */
const saveMetadata = async <TData>(
  job: DeferrableBroadcastJob<TData>,
  adapter: BroadcastSendJobAdapter<TData>,
  metadata: BroadcastMetadataPayload,
): Promise<void> => {
  try {
    await job.updateData(adapter.withMetadata(job.data, metadata))
  } catch (error) {
    logger.warn(
      { err: error, jobId: job.id },
      "Could not save the pacing state of a broadcast job",
    )
  }
}

/**
 * Parks the job until `delayMs` from now and unwinds to the worker; the attempt
 * is not counted. The wakeup slot the gate kept (or none, forgetting a stale
 * one) and the deferral count are saved with it: the count lets the other
 * deferral gates tell these parks from their own, since BullMQ counts every
 * park in `attemptsStarted`.
 */
const deferJob = async <TData>(
  job: DeferrableBroadcastJob<TData>,
  token: string,
  adapter: BroadcastSendJobAdapter<TData>,
  gated: GatedMetadata,
  next: { delayMs: number; heldSlotAt: number | undefined },
): Promise<never> => {
  await saveMetadata(job, adapter, {
    ...gated,
    heldSlotAt: next.heldSlotAt,
    paceDeferrals: (gated.paceDeferrals ?? 0) + 1,
  })
  await job.moveToDelayed(Date.now() + next.delayMs, token)
  throw new DelayedError()
}

/** One warn per inbox per minute while the gate cannot reach Redis; the rest are debug. */
const takeGateUnavailableWarnTurn = createKeyThrottle(
  GATE_UNAVAILABLE_WARN_INTERVAL_MS,
)

/**
 * The gate itself: admitted jobs return, the rest are parked and `DelayedError`
 * is thrown. A deferral keeps the claim; the job is not failed, not retried,
 * and its recipient is untouched. A Redis error defers the job briefly: the
 * send is never made ungated and the recipient never fails for it.
 */
const admitOrDefer = async <TData>(
  job: DeferrableBroadcastJob<TData>,
  token: string,
  adapter: BroadcastSendJobAdapter<TData>,
  gated: GatedMetadata,
): Promise<void> => {
  let decision: Awaited<ReturnType<typeof admitSend>>
  try {
    decision = await admitSend({
      inboxId: gated.inboxId,
      channel: gated.channel,
      weight: gated.weight ?? 1,
      heldSlotAt: gated.heldSlotAt ?? null,
    })
  } catch (error) {
    const log = takeGateUnavailableWarnTurn(gated.inboxId)
      ? logger.warn.bind(logger)
      : logger.debug.bind(logger)
    log(
      { err: error, jobId: job.id, inboxId: gated.inboxId },
      "Inbox send gate unavailable: deferring the broadcast send",
    )
    return await deferJob(job, token, adapter, gated, {
      delayMs: GATE_UNAVAILABLE_RETRY_MS + jitterMs(GATE_UNAVAILABLE_RETRY_MS),
      heldSlotAt: gated.heldSlotAt,
    })
  }
  if (decision.outcome === "admitted") {
    // A slot kept by an earlier deferral is stale now; forget it (one write,
    // and only for a job that has one).
    if (gated.heldSlotAt !== undefined) {
      await saveMetadata(job, adapter, { ...gated, heldSlotAt: undefined })
    }
    return
  }
  return await deferJob(job, token, adapter, gated, {
    delayMs:
      decision.retryInMs + jitterMs(DEFER_JITTER_MS[decision.reason] ?? 0),
    heldSlotAt: decision.heldSlotAt ?? undefined,
  })
}

/** Gives the job's in-flight place back. Idempotent; a failure is only logged (the claim expires on its own). */
const releaseClaim = async (
  jobId: string | undefined,
  gated: GatedMetadata,
): Promise<void> => {
  if (!jobId) {
    return
  }
  try {
    await releaseInFlight({
      inboxId: gated.inboxId,
      channel: gated.channel,
      jobIds: [jobId],
    })
  } catch (error) {
    logger.warn(
      { err: error, jobId, inboxId: gated.inboxId },
      "Could not release the in-flight claim of a broadcast job",
    )
  }
}

/** Whether the job is later than `thresholdMs` past the time it was due. */
const isLateBy = (
  job: Pick<Job, "timestamp" | "opts">,
  thresholdMs: number,
): boolean => Date.now() - (job.timestamp + (job.opts.delay ?? 0)) > thresholdMs

const isDelayed = (error: unknown): boolean =>
  error instanceof DelayedError ||
  (error instanceof Error && error.name === "DelayedError")

/** The job will not run again: its last attempt, or an error that stops retries. */
const isLastFailure = (error: unknown, job: Job): boolean =>
  isFinalAttempt(job) ||
  (error instanceof Error && error.name === "UnrecoverableError")

/**
 * How many times this gate parked the job. BullMQ counts every park in
 * `attemptsStarted`, so a deferral gate that budgets its own parks by that
 * count (`deferralsSoFar`) subtracts these. Only a job that holds an in-flight
 * place counts: a step of an admitted flow only inherits its parent's metadata.
 */
export const pacingDeferralsOf = <TData>(
  adapter: BroadcastSendJobAdapter<TData>,
  data: TData,
): number =>
  adapter.lateOnlyAfterMs?.(data) === undefined
    ? (adapter.metadataOf(data)?.paceDeferrals ?? 0)
    : 0

type BroadcastSendProcessor<TData, TResult> = (
  job: Job<TData>,
  token?: string,
) => Promise<TResult>

/**
 * Wraps a queue processor with the broadcast send-side pacing:
 * 1. At the very start, before the processor does anything, a gated job asks
 *    the inbox's gate whether it may start now (see `admitOrDefer`).
 * 2. Whatever way the job ends for good, its in-flight place is released: it
 *    returned (done, or skipped by a blocked owner or the sendable guard), or it threw on its last attempt. A throw that BullMQ will
 *    retry, and any deferral (this gate's or another's), keep the place: the
 *    job is still in the queue.
 *
 * A job removed from the queue, or one that stalled out, never reaches this
 * code; its place expires with the ledger's grace.
 *
 * Jobs the adapter does not recognise, and calls without a lock token (BullMQ
 * needs it to park a job), run the processor untouched.
 */
export const withBroadcastSendAdmission =
  <TData, TResult>(
    adapter: BroadcastSendJobAdapter<TData>,
    processor: BroadcastSendProcessor<TData, TResult>,
  ): BroadcastSendProcessor<TData, TResult> =>
  async (job, token) => {
    const gated = asGated(adapter.metadataOf(job.data))
    if (!gated || token === undefined) {
      return await processor(job, token)
    }
    const lateOnlyAfterMs = adapter.lateOnlyAfterMs?.(job.data)
    if (lateOnlyAfterMs !== undefined) {
      // A step that holds no place: on time it runs untouched (no Redis call).
      if (isLateBy(job, lateOnlyAfterMs)) {
        await admitOrDefer(job, token, adapter, { ...gated, weight: 1 })
      }
      return await processor(job, token)
    }
    await admitOrDefer(job, token, adapter, gated)
    try {
      const result = await processor(job, token)
      await releaseClaim(job.id, gated)
      return result
    } catch (error) {
      if (!isDelayed(error) && isLastFailure(error, job)) {
        await releaseClaim(job.id, gated)
      }
      throw error
    }
  }
