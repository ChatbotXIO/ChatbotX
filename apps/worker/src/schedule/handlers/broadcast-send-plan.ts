import {
  type BroadcastForSend,
  type BroadcastRecipientForSend,
  type BroadcastSendInbox,
  bookSends,
  broadcastService,
  claimInFlight,
  flowService,
  listDrainedInboxIds,
  markInboxesDrained,
  releaseInFlight,
  renewInFlight,
} from "@chatbotx.io/business"
import { isStatementTimeoutError } from "@chatbotx.io/database/client"
import {
  INBOX_SEND_FILL_ROUNDS,
  INBOX_SEND_LANE_READ_TIMEOUT_MS,
  INBOX_SEND_MAX_LANES_PER_TICK,
  INBOX_SEND_PROBE_TIMEOUT_MS,
  INBOX_SEND_RECONCILE_LIMIT,
  INBOX_SEND_RECONCILE_TICK_BUDGET,
  INBOX_SEND_ROTATION_LANES,
  resolveBroadcastFlowSend,
} from "@chatbotx.io/database/partials"
import {
  broadcastContactSendJobId,
  chatQueue,
  integrationQueue,
} from "@chatbotx.io/worker-config"
import { env } from "../../env"
import { logger } from "../../lib/logger"

/** Only the literal "false" turns pacing off (env validation may be skipped). */
const isSendSpreadEnabled = () => env.BROADCAST_SPREAD_SENDS !== "false"

const MS_PER_MINUTE = 60_000

/** The place a send's job holds in its inbox's in-flight ledger. */
export type InFlightClaimRef = BroadcastSendInbox & { jobId: string }

export type PlannedSend = {
  recipient: BroadcastRecipientForSend
  /** Epoch ms the send may start. */
  sendAt: number
  /** Set for a send that was booked and claimed; absent for one that is not paced. */
  claim?: InFlightClaimRef
  /** The messages the recipient is expected to cost (what booking and the job's pacing gate weigh). */
  weight?: number
}

export type TickPlan = {
  sends: PlannedSend[]
  /** Pending recipients, or recipients not yet known to be none, remain for a later minute. */
  hasMore: boolean
  /** Redis could not book or claim: nothing is handed off this tick. */
  pacingUnavailable: boolean
}

export type BroadcastTickInput = {
  broadcast: BroadcastForSend
  /** The broadcast's recipients per minute. */
  batchSize: number
  /** Recipients that fail their own checks are settled, never booked. */
  isSendable: (recipient: BroadcastRecipientForSend) => boolean
}

/** One inbox's part of a tick: what it may take and what was read for it. */
type InboxLane = {
  inbox: BroadcastSendInbox
  /** Jobs this broadcast may still add to the inbox's in-flight ledger (0 while paused). */
  room: number
  /** Recipients asked for across the fill rounds. */
  requested: number
  recipients: BroadcastRecipientForSend[]
  /** A read came back short: the inbox has no more pending recipients. */
  isDrained: boolean
  /**
   * Not known to hold recipients (found by rotation, not by the head read): its
   * reads run under the short statement timeout, `INBOX_SEND_PROBE_TIMEOUT_MS`.
   */
  isProbe: boolean
}

type LaneBooking = {
  sends: PlannedSend[]
  /** Read recipients that were not handed off: they stay pending. */
  hasLeftover: boolean
}

/** `total` split into `parts` near-equal whole numbers; the remainder starts at `offset`. */
const splitEvenly = (total: number, parts: number, offset: number): number[] =>
  Array.from({ length: parts }, (_, index) => {
    const position = (((index - offset) % parts) + parts) % parts
    return Math.floor(total / parts) + (position < total % parts ? 1 : 0)
  })

type TickSelection = {
  inboxes: BroadcastSendInbox[]
  /** The inboxes of `inboxes` not known to hold recipients. */
  probeInboxIds: ReadonlySet<string>
}

/**
 * The inboxes this tick works: all of them up to the lane cap, else a window of
 * the cap's size over the inboxes in id order. Inboxes known to hold recipients
 * (`holderInboxIds`, `null` when not looked up) take the lanes, all but
 * `INBOX_SEND_ROTATION_LANES` while other inboxes exist; the other lanes, at
 * least those few, go to the other inboxes, rotating, so no inbox starves
 * behind holders that cannot send (paused, full) and lanes the holders do not
 * use go to the search for the rest. Both parts move on every minute, so each
 * inbox gets its turn (for its recipients and for reconciling its claims).
 */
const selectTickInboxes = (
  inboxes: BroadcastSendInbox[],
  rotation: number,
  holderInboxIds: ReadonlySet<string> | null,
): TickSelection => {
  if (!holderInboxIds || inboxes.length <= INBOX_SEND_MAX_LANES_PER_TICK) {
    return { inboxes, probeInboxIds: new Set() }
  }
  const ordered = inboxes.toSorted(
    (left, right) =>
      Number(left.inboxId > right.inboxId) -
      Number(left.inboxId < right.inboxId),
  )
  const holders = ordered.filter((inbox) => holderInboxIds.has(inbox.inboxId))
  const others = ordered.filter((inbox) => !holderInboxIds.has(inbox.inboxId))
  const holderCount = Math.min(
    holders.length,
    INBOX_SEND_MAX_LANES_PER_TICK -
      Math.min(INBOX_SEND_ROTATION_LANES, others.length),
  )
  const holderLanes = takeRotatingWindow(holders, holderCount, rotation)
  const probeCount = Math.min(
    others.length,
    INBOX_SEND_MAX_LANES_PER_TICK - holderLanes.length,
  )
  const probeLanes = takeRotatingWindow(others, probeCount, rotation)
  return {
    inboxes: [...holderLanes, ...probeLanes],
    probeInboxIds: new Set(probeLanes.map((inbox) => inbox.inboxId)),
  }
}

/** `count` consecutive items of `ordered` (wrapping) starting at a position that moves by `count` each minute. */
const takeRotatingWindow = (
  ordered: BroadcastSendInbox[],
  count: number,
  rotation: number,
): BroadcastSendInbox[] => {
  if (ordered.length <= count) {
    return ordered
  }
  const start = (rotation * count) % ordered.length
  return Array.from(
    { length: count },
    (_, index) =>
      ordered[(start + index) % ordered.length] as BroadcastSendInbox,
  )
}

/**
 * The id of the job that carries this recipient's send (the same id the
 * hand-off enqueues), which is also the key of its in-flight claim. A flow
 * and a template are mutually exclusive on a page, so one id covers it.
 */
const broadcastRecipientJobId = (
  broadcast: BroadcastForSend,
  inboxId: string,
  contactId: string,
): string =>
  broadcastContactSendJobId(
    broadcast.id,
    contactId,
    resolveBroadcastFlowSend(broadcast, inboxId) ? "flow" : "template",
    broadcast.resumeCount,
  )

/** Today's behaviour: the next page of recipients, all sent now, no booking. */
const planUnpaced = async (input: BroadcastTickInput): Promise<TickPlan> => {
  const recipients = await broadcastService.listPendingRecipients({
    broadcastId: input.broadcast.id,
    limit: input.batchSize,
  })
  const startedAt = Date.now()
  return {
    sends: recipients.map((recipient) => ({ recipient, sendAt: startedAt })),
    hasMore: recipients.length === input.batchSize,
    pacingUnavailable: false,
  }
}

/** Messages one recipient costs on an inbox: a flow's start node, else one template. */
const estimateMessagesPerRecipient = async (
  broadcast: BroadcastForSend,
  inboxId: string,
  estimates: Map<string, number>,
): Promise<number> => {
  const flowId = resolveBroadcastFlowSend(broadcast, inboxId)
  if (!flowId) {
    return 1
  }
  const known = estimates.get(flowId)
  if (known !== undefined) {
    return known
  }
  const estimate = await flowService.estimateStartNodeMessages({
    workspaceId: broadcast.workspaceId,
    flowId,
  })
  estimates.set(flowId, estimate)
  return estimate
}

const FLOW_JOB_ID_SUFFIX = /-flow-r\d+$/

/**
 * The queue a send job lives in, read off the end of its id (see
 * `broadcastContactSendJobId`: `-flow-r<n>` is a flow dispatch on
 * `integration`, `-template-r<n>` a template send on `chat`).
 */
const queueOfJobId = (jobId: string) =>
  FLOW_JOB_ID_SUFFIX.test(jobId) ? integrationQueue : chatQueue

/**
 * Which of these send jobs are gone for good (removed or trimmed) or finished
 * (completed or failed for the last time). One round of `HMGET`s per queue,
 * O(1) per job (`HMGET` of the job hash through the queue's own client and
 * `toKey`): `getJobState` would scan the shared wait lists. `timestamp` is
 * set when a job is added and `finishedOn` only when it ends, so a job with no
 * `timestamp` is missing and one with a `finishedOn` is over. A job that is
 * only waiting, delayed, active or between retries is neither.
 */
const findEndedJobIds = async (jobIds: string[]): Promise<Set<string>> => {
  const ended = new Set<string>()
  for (const [queue, ids] of Map.groupBy(jobIds, queueOfJobId)) {
    const client = await queue.client
    // Sent together on the queue's one connection: a single write, no waiting
    // between the reads.
    const fields = await Promise.all(
      ids.map((jobId) =>
        client.hmget(queue.toKey(jobId), "finishedOn", "timestamp"),
      ),
    )
    for (const [index, [finishedOn, timestamp]] of fields.entries()) {
      const jobId = ids[index]
      if (jobId !== undefined && (timestamp === null || finishedOn !== null)) {
        ended.add(jobId)
      }
    }
  }
  return ended
}

/**
 * Settles the claims past their deadline: the ones whose job is still queued
 * or running are renewed (a send outage must not free their places and let the
 * backlog grow), the ones whose job ended or is gone are released. Returns how
 * many were released. Errors propagate: the tick then hands off nothing.
 */
const reconcileExpiredClaims = async (
  inbox: BroadcastSendInbox,
  jobIds: string[],
): Promise<number> => {
  const ended = await findEndedJobIds(jobIds)
  const live = jobIds.filter((jobId) => !ended.has(jobId))
  await renewInFlight({ ...inbox, jobIds: live })
  await releaseInFlight({ ...inbox, jobIds: [...ended] })
  return ended.size
}

/** What is left of the claims one planner tick may reconcile, across the broadcast's inboxes. */
type ReconcileBudget = { remaining: number }

/** The budget each selected lane is sure to get; what others leave unused goes to the lanes read after them. */
const reconcileShareOf = (laneCount: number): number =>
  Math.min(
    INBOX_SEND_RECONCILE_LIMIT,
    Math.floor(INBOX_SEND_RECONCILE_TICK_BUDGET / Math.max(1, laneCount)),
  )

/**
 * The inbox's room for this broadcast: the ledger's free places split evenly
 * between the senders on the inbox (this broadcast always counts as one, even
 * before its first booking, and gets at
 * least one place while any is free). A paused inbox has none, so its share
 * goes to the others; its recipients stay pending and block completion.
 * `reservedForLaterLanes` is the part of the reconcile budget kept for the
 * lanes read after this one.
 */
const readInboxRoom = async (
  inbox: BroadcastSendInbox,
  broadcastId: string,
  budget: ReconcileBudget,
  reservedForLaterLanes: number,
): Promise<InboxLane> => {
  const readRoom = (expiredLimit: number) =>
    claimInFlight({
      ...inbox,
      sourceId: broadcastId,
      claims: [],
      expiredLimit,
    })
  let current = await readRoom(
    Math.max(
      0,
      Math.min(
        INBOX_SEND_RECONCILE_LIMIT,
        budget.remaining - reservedForLaterLanes,
      ),
    ),
  )
  budget.remaining -= current.expiredJobIds.length
  if (
    current.expiredJobIds.length > 0 &&
    (await reconcileExpiredClaims(inbox, current.expiredJobIds)) > 0
  ) {
    current = await readRoom(0)
  }
  const { room, activeSources, paused } = current
  const ownRoom =
    paused || room <= 0
      ? 0
      : Math.max(1, Math.floor(room / Math.max(1, activeSources)))
  return {
    inbox,
    room: ownRoom,
    requested: 0,
    recipients: [],
    isDrained: false,
    isProbe: false,
  }
}

/**
 * The statement timeout of a lane's scoped read: the short one for a probe
 * (not known to hold recipients), the generous one for any other lane (a known
 * holder; and every lane of a broadcast whose inboxes fit in one tick, where no
 * head read tells them apart). A single inbox reads the plain page, no timeout.
 */
const scopedReadTimeoutMs = (
  isScoped: boolean,
  isProbe: boolean,
): number | undefined => {
  if (!isScoped) {
    return
  }
  return isProbe ? INBOX_SEND_PROBE_TIMEOUT_MS : INBOX_SEND_LANE_READ_TIMEOUT_MS
}

/**
 * One lane's page of pending recipients. A probe lane (not known to hold
 * recipients) runs under a statement timeout: proving an inbox empty can scan
 * much of the pending audience. `null` when it timed out: the lane is neither
 * drained nor sent this tick and gets another turn by rotation.
 */
const readLaneRecipients = async (
  input: BroadcastTickInput,
  lane: InboxLane,
  isScoped: boolean,
  page: { limit: number; afterContactInboxId?: string },
  timeoutMs: number | undefined,
): Promise<BroadcastRecipientForSend[] | null> => {
  try {
    return await broadcastService.listPendingRecipients({
      broadcastId: input.broadcast.id,
      limit: page.limit,
      ...(isScoped ? { inboxId: lane.inbox.inboxId } : {}),
      ...(page.afterContactInboxId
        ? { afterContactInboxId: page.afterContactInboxId }
        : {}),
      ...(timeoutMs === undefined ? {} : { statementTimeoutMs: timeoutMs }),
    })
  } catch (error) {
    if (!isStatementTimeoutError(error)) {
      throw error
    }
    logger.debug(
      { broadcastId: input.broadcast.id, inboxId: lane.inbox.inboxId },
      "Pending read of an inbox timed out: it is tried again by rotation",
    )
    return null
  }
}

/**
 * Reads recipients for the inboxes in bounded rounds. Each round splits what is
 * left of the batch evenly (the remainder rotating by minute) over the inboxes
 * that can still take more, so the share an inbox cannot use (it ran out of
 * recipients, or of in-flight room) goes to the others in the next round.
 */
const fillLanes = async (
  input: BroadcastTickInput,
  lanes: InboxLane[],
  isScoped: boolean,
  rotation: number,
): Promise<void> => {
  let remaining = input.batchSize
  let open = lanes.filter((lane) => lane.room > 0)
  for (
    let round = 0;
    round < INBOX_SEND_FILL_ROUNDS && remaining > 0 && open.length > 0;
    round++
  ) {
    const shares = splitEvenly(remaining, open.length, rotation)
    const stillOpen: InboxLane[] = []
    for (const [index, lane] of open.entries()) {
      const roomLeft = lane.room - lane.recipients.length
      const limit = Math.min(shares[index] ?? 0, roomLeft)
      if (limit > 0) {
        const cursor = lane.recipients.at(-1)?.contactInboxId
        const recipients = await readLaneRecipients(
          input,
          lane,
          isScoped,
          {
            limit,
            ...(cursor ? { afterContactInboxId: cursor } : {}),
          },
          scopedReadTimeoutMs(isScoped, lane.isProbe),
        )
        if (recipients === null) {
          continue
        }
        lane.requested += limit
        lane.recipients.push(...recipients)
        remaining -= recipients.length
        lane.isDrained = recipients.length < limit
      }
      if (!lane.isDrained && roomLeft - limit > 0) {
        stillOpen.push(lane)
      }
    }
    open = stillOpen
  }
}

/**
 * A paused or full inbox (no room) is never read, so it cannot tell whether it
 * has anything pending and would hold the broadcast open for ever when it has
 * not. Called only when such lanes are all that keeps completion open: one
 * bounded existence read each marks the empty ones drained.
 */
const settleEmptyBlockedLanes = async (
  input: BroadcastTickInput,
  lanes: InboxLane[],
  isScoped: boolean,
): Promise<void> => {
  for (const lane of lanes) {
    if (lane.room > 0 || lane.isDrained) {
      continue
    }
    // Proving an inbox empty is the unbounded read: always the short timeout.
    const pending = await readLaneRecipients(
      input,
      lane,
      isScoped,
      { limit: 1 },
      scopedReadTimeoutMs(isScoped, true),
    )
    if (pending === null) {
      continue
    }
    lane.isDrained = pending.length === 0
  }
}

/**
 * Claims the booked jobs' places. The claim is chunked, so an error can come
 * after some chunks were granted and the caller cannot tell which: give back
 * every id of the call (a release is idempotent) before the error goes on.
 */
const claimBooked = async (
  inbox: BroadcastSendInbox,
  broadcastId: string,
  booked: { jobId: string; startsInMs: number }[],
): Promise<{ granted: number }> => {
  if (booked.length === 0) {
    return { granted: 0 }
  }
  try {
    return await claimInFlight({
      ...inbox,
      sourceId: broadcastId,
      claims: booked,
    })
  } catch (error) {
    await releaseClaimRefs(booked.map(({ jobId }) => ({ ...inbox, jobId })))
    throw error
  }
}

/**
 * Books, claims and times one inbox's recipients. Recipients that fail their
 * own checks are settled without a booking. An inbox that was read and had
 * nothing pending removes the broadcast's demand from the inbox's pacing.
 * `weight` is the messages one recipient costs here.
 */
const bookLane = async (
  input: BroadcastTickInput,
  lane: InboxLane,
  weight: number,
): Promise<LaneBooking> => {
  const { broadcast } = input
  const { inboxId, channel } = lane.inbox
  if (lane.requested > 0 && lane.recipients.length === 0) {
    await bookSends({
      inboxId,
      channel,
      sourceId: broadcast.id,
      ratePerMinute: lane.requested,
      weights: [],
    })
    return { sends: [], hasLeftover: false }
  }
  const sendable: BroadcastRecipientForSend[] = []
  const settledSends: PlannedSend[] = []
  for (const recipient of lane.recipients) {
    if (input.isSendable(recipient)) {
      sendable.push(recipient)
    } else {
      settledSends.push({ recipient, sendAt: Date.now() })
    }
  }
  if (sendable.length === 0) {
    return { sends: settledSends, hasLeftover: false }
  }
  const bookedAt = Date.now()
  const { delaysMs } = await bookSends({
    inboxId,
    channel,
    sourceId: broadcast.id,
    ratePerMinute: lane.requested,
    weights: sendable.map(() => weight),
  })
  const booked = sendable.slice(0, delaysMs.length).map((recipient, index) => ({
    recipient,
    startsInMs: delaysMs[index] ?? 0,
    jobId: broadcastRecipientJobId(broadcast, inboxId, recipient.contactId),
  }))
  const { granted } = await claimBooked(
    { inboxId, channel },
    broadcast.id,
    booked,
  )
  const claimedSends = booked
    .slice(0, granted)
    .map(({ recipient, startsInMs, jobId }) => ({
      recipient,
      sendAt: bookedAt + startsInMs,
      claim: { inboxId, channel, jobId },
      weight,
    }))
  return {
    sends: [...settledSends, ...claimedSends],
    hasLeftover: claimedSends.length < sendable.length,
  }
}

/** Gives back the places held by jobs that were never added; a failure here is only logged. */
const releaseClaimRefs = async (claims: InFlightClaimRef[]): Promise<void> => {
  const claimsByInbox = Map.groupBy(claims, (claim) => claim.inboxId)
  for (const [inboxId, claims] of claimsByInbox) {
    try {
      await releaseInFlight({
        inboxId,
        channel: claims[0].channel,
        jobIds: claims.map((claim) => claim.jobId),
      })
    } catch (error) {
      logger.warn({ err: error, inboxId }, "Could not release in-flight claims")
    }
  }
}

/** Gives back the places held by sends whose job was never added. */
export const releaseClaims = (sends: PlannedSend[]): Promise<void> =>
  releaseClaimRefs(sends.flatMap((send) => (send.claim ? [send.claim] : [])))

/**
 * The inboxes an earlier tick of this run found with nothing pending: they are
 * not read again. One Redis read; when it fails every inbox is read as before.
 */
const readDrainedInboxIds = async (
  broadcast: BroadcastForSend,
): Promise<Set<string>> => {
  try {
    return new Set(
      await listDrainedInboxIds({
        broadcastId: broadcast.id,
        resumeCount: broadcast.resumeCount,
      }),
    )
  } catch (error) {
    logger.warn(
      { err: error, broadcastId: broadcast.id },
      "Could not read the drained inboxes: reading every inbox this tick",
    )
    return new Set()
  }
}

/**
 * Remembers the inboxes whose read came back empty (their pacing demand was
 * just removed): nothing is pending there, so later ticks skip them. A lane
 * that read some recipients is remembered by the tick that reads none, which
 * keeps rows that failed to hand off from being skipped. A failure only
 * costs a repeated read.
 */
const rememberDrainedLanes = (
  broadcast: BroadcastForSend,
  lanes: InboxLane[],
): Promise<void> =>
  rememberDrainedInboxIds(
    broadcast,
    lanes
      .filter((lane) => lane.isDrained && lane.recipients.length === 0)
      .map((lane) => lane.inbox.inboxId),
  )

/** Marks inboxes drained in the run's set. A failure only costs a repeated read. */
const rememberDrainedInboxIds = async (
  broadcast: BroadcastForSend,
  drainedInboxIds: string[],
): Promise<void> => {
  try {
    await markInboxesDrained(
      { broadcastId: broadcast.id, resumeCount: broadcast.resumeCount },
      drainedInboxIds,
    )
  } catch (error) {
    logger.warn(
      { err: error, broadcastId: broadcast.id },
      "Could not remember the drained inboxes",
    )
  }
}

/**
 * A broadcast over more inboxes than a tick works first looks at the head of
 * its pending recipients (one light read, on the partial unsent index): the
 * inboxes in it hold recipients, so they get the lanes before empty ones. When
 * the head is short it lists every pending recipient, so each other inbox is
 * empty: those are marked drained at once (the broadcast then completes right
 * after its last recipient). A full head only tells holders, it marks nothing.
 * Returns the undrained inboxes left, and the holders (`null` when the inboxes
 * fit in one tick and no head was read).
 */
const readHead = async (
  input: BroadcastTickInput,
  undrainedInboxes: BroadcastSendInbox[],
): Promise<{
  undrainedInboxes: BroadcastSendInbox[]
  holderInboxIds: Set<string> | null
}> => {
  if (undrainedInboxes.length <= INBOX_SEND_MAX_LANES_PER_TICK) {
    return { undrainedInboxes, holderInboxIds: null }
  }
  const head = await broadcastService.listHeadPendingInboxes({
    broadcastId: input.broadcast.id,
    limit: input.batchSize,
  })
  const holderInboxIds = new Set(head.inboxIds)
  if (!head.isComplete) {
    return { undrainedInboxes, holderInboxIds }
  }
  const emptyInboxIds = undrainedInboxes
    .map((inbox) => inbox.inboxId)
    .filter((inboxId) => !holderInboxIds.has(inboxId))
  await rememberDrainedInboxIds(input.broadcast, emptyInboxIds)
  return {
    undrainedInboxes: undrainedInboxes.filter((inbox) =>
      holderInboxIds.has(inbox.inboxId),
    ),
    holderInboxIds,
  }
}

const pacingUnavailablePlan = (
  error: unknown,
  broadcastId: string,
): TickPlan => {
  logger.warn(
    { err: error, broadcastId },
    "Broadcast pacing unavailable: handing off nothing this tick",
  )
  return { sends: [], hasMore: true, pacingUnavailable: true }
}

/**
 * What follows the bookings: settling blocked lanes, remembering drained ones
 * and the stray read. Database reads here can throw; the caller then gives the
 * tick's claims back.
 */
const finishTick = async (
  input: BroadcastTickInput,
  tick: {
    inboxes: BroadcastSendInbox[]
    lanes: InboxLane[]
    bookings: LaneBooking[]
    sends: PlannedSend[]
    isScoped: boolean
    /** Inboxes with recipients possibly pending that this tick did not work. */
    unvisitedCount: number
  },
): Promise<TickPlan> => {
  const { inboxes, lanes, bookings, sends, isScoped, unvisitedCount } = tick
  const hasOpenLane =
    bookings.some((booking) => booking.hasLeftover) ||
    lanes.some((lane) => lane.room > 0 && !lane.isDrained)
  if (!hasOpenLane) {
    await settleEmptyBlockedLanes(input, lanes, isScoped)
  }
  await rememberDrainedLanes(input.broadcast, lanes)

  // An inbox this tick did not work was not seen drained: it may hold recipients.
  const hasPendingInbox =
    unvisitedCount > 0 ||
    bookings.some((booking) => booking.hasLeftover) ||
    lanes.some((lane) => !lane.isDrained)
  if (hasPendingInbox || (!isScoped && inboxes.length === 1)) {
    return { sends, hasMore: hasPendingInbox, pacingUnavailable: false }
  }
  const strayLimit =
    input.batchSize -
    lanes.reduce((sum, lane) => sum + lane.recipients.length, 0)
  if (strayLimit <= 0) {
    return { sends, hasMore: true, pacingUnavailable: false }
  }
  // Recipients outside every inbox of the broadcast (e.g. on a removed page)
  // are not paced; they are handed off so they settle (a page check fails
  // them). Every inbox is drained here, so a plain page holds at most the rows
  // this tick already read plus the strays: filter them in memory.
  const inboxIds = new Set(inboxes.map((inbox) => inbox.inboxId))
  const page = await broadcastService.listPendingRecipients({
    broadcastId: input.broadcast.id,
    limit: input.batchSize,
  })
  const pendingStrays = page.filter(
    (recipient) => !inboxIds.has(recipient.contactInbox?.inboxId ?? ""),
  )
  const strays = pendingStrays.slice(0, strayLimit)
  const startedAt = Date.now()
  return {
    sends: [
      ...sends,
      ...strays.map((recipient) => ({ recipient, sendAt: startedAt })),
    ],
    hasMore:
      page.length === input.batchSize || pendingStrays.length > strayLimit,
    pacingUnavailable: false,
  }
}

/**
 * This minute's recipients and when each one is sent. The batch is split
 * between the broadcast's inboxes (see `fillLanes`); each inbox books its
 * recipients against its own adaptive cap and holds a place in its in-flight
 * ledger for every job it hands off. Whatever is not booked or claimed stays
 * pending for a later minute.
 *
 * A Redis error while booking or claiming hands off nothing (fail closed).
 * With spreading off, this is the plain next page, sent now.
 */
export const planBroadcastTick = async (
  input: BroadcastTickInput,
): Promise<TickPlan> => {
  if (!isSendSpreadEnabled()) {
    return await planUnpaced(input)
  }
  const { inboxes, resolvedInboxCount } =
    await broadcastService.listSendInboxes(input.broadcast)
  // A broadcast aimed at a single inbox has no one to share with: every
  // pending recipient is its own. With several targets (even if only one is
  // connected) a recipient may belong to a disconnected inbox, so reads stay
  // scoped and the stray read settles the rest.
  const isScoped = resolvedInboxCount > 1
  const rotation = Math.floor(Date.now() / MS_PER_MINUTE)
  const drainedInboxIds = await readDrainedInboxIds(input.broadcast)
  const budget: ReconcileBudget = {
    remaining: INBOX_SEND_RECONCILE_TICK_BUDGET,
  }
  const { undrainedInboxes, holderInboxIds } = await readHead(
    input,
    inboxes.filter((inbox) => !drainedInboxIds.has(inbox.inboxId)),
  )
  const { inboxes: tickInboxes, probeInboxIds } = selectTickInboxes(
    undrainedInboxes,
    rotation,
    holderInboxIds,
  )
  const unvisitedCount = undrainedInboxes.length - tickInboxes.length
  const lanes = new Array<InboxLane>(tickInboxes.length)
  try {
    // Rooms are read starting from a different inbox each minute, so the
    // reconciliation budget is not always spent on the same first inboxes;
    // each lane lands at its inbox's own index.
    const laneShare = reconcileShareOf(tickInboxes.length)
    for (let position = 0; position < tickInboxes.length; position++) {
      const index = (position + rotation) % tickInboxes.length
      const inbox = tickInboxes[index] as BroadcastSendInbox
      const lane = await readInboxRoom(
        inbox,
        input.broadcast.id,
        budget,
        laneShare * (tickInboxes.length - 1 - position),
      )
      lanes[index] = { ...lane, isProbe: probeInboxIds.has(inbox.inboxId) }
    }
  } catch (error) {
    return pacingUnavailablePlan(error, input.broadcast.id)
  }
  await fillLanes(input, lanes, isScoped, rotation)

  // Before the Redis-only block: a database error here must throw (and retry
  // the job) like any other, not read as "pacing unavailable".
  const estimates = new Map<string, number>()
  const weights: number[] = []
  for (const lane of lanes) {
    weights.push(
      lane.recipients.some(input.isSendable)
        ? await estimateMessagesPerRecipient(
            input.broadcast,
            lane.inbox.inboxId,
            estimates,
          )
        : 1,
    )
  }
  const bookings: LaneBooking[] = []
  try {
    for (const [index, lane] of lanes.entries()) {
      bookings.push(await bookLane(input, lane, weights[index] ?? 1))
    }
  } catch (error) {
    await releaseClaims(bookings.flatMap((booking) => booking.sends))
    return pacingUnavailablePlan(error, input.broadcast.id)
  }

  const sends = bookings.flatMap((booking) => booking.sends)
  try {
    return await finishTick(input, {
      inboxes,
      lanes,
      bookings,
      sends,
      isScoped,
      unvisitedCount,
    })
  } catch (error) {
    // Handed off nothing yet: give back every place this tick claimed, and let
    // the job fail and retry like any other database error.
    await releaseClaims(sends)
    throw error
  }
}
