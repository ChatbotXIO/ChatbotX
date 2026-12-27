import {
  BROADCAST_DISPATCH_WINDOW_MS,
  type ChannelType,
  findInboxSendPacingPolicy,
  INBOX_SEND_ADMISSION_BURST,
  INBOX_SEND_ADMISSION_EARLY_TOLERANCE_MS,
  INBOX_SEND_ADMISSION_TTL_MS,
  INBOX_SEND_CLAIM_GRACE_MS,
  INBOX_SEND_CLAIM_MEAN_WEIGHT,
  INBOX_SEND_CUT_COOLDOWN_MS,
  INBOX_SEND_DEMAND_TTL_MS,
  INBOX_SEND_GOOD_FEEDBACK_INTERVAL_MS,
  INBOX_SEND_HORIZON_MS,
  INBOX_SEND_LEDGER_IDLE_TTL_MS,
  INBOX_SEND_MAX_SOURCES,
  INBOX_SEND_MIN_CAP_PER_SECOND,
  INBOX_SEND_RECOVERY_QUIET_MS,
  INBOX_SEND_SCRIPT_CHUNK,
  INBOX_SEND_STATE_TTL_MS,
  type InboxSendPacingPolicy,
  inboxSendRecovery,
} from "@chatbotx.io/database/partials"
import { cacheConnections, type Redis } from "@chatbotx.io/redis"
import { createKeyThrottle } from "@chatbotx.io/utils"
import {
  type AdmitSendResult,
  type InboxSendSignal,
  parseAdmitSendReply,
  resolveFeedbackAction,
  spreadSpacingMs,
} from "./policy"
import {
  ADMIT_SEND_SCRIPT,
  BOOK_SENDS_SCRIPT,
  CLAIM_IN_FLIGHT_SCRIPT,
  RECORD_FEEDBACK_SCRIPT,
  RELEASE_IN_FLIGHT_SCRIPT,
  RENEW_IN_FLIGHT_SCRIPT,
} from "./scripts"

export type BookSendsInput = {
  inboxId: string
  channel: ChannelType
  /** The broadcast (or other sender) booking; its demand is tracked per source. */
  sourceId: string
  /** The recipients per minute this source wants on this inbox. */
  ratePerMinute: number
  /**
   * One weight per recipient, in send order: the messages that recipient
   * costs. A weight above the cap is clamped to the cap. An empty list removes
   * the source's demand (it has nothing left to send here).
   */
  weights: readonly number[]
}

export type BookSendsResult = {
  /** The inbox is paused: nothing is booked until it ends. */
  paused: boolean
  /**
   * Delay from now, in ms, for each booked recipient: a prefix of `weights`.
   * Fewer than `weights.length` means the rest were not booked (share, horizon
   * or source limit) and stay pending for the next call.
   */
  delaysMs: number[]
}

export type RecordFeedbackInput = {
  inboxId: string
  channel: ChannelType
  signal: InboxSendSignal
}

export type AdmitSendInput = {
  inboxId: string
  channel: ChannelType
  /** The messages the job is expected to send (a whole number, clamped to 1..the policy's starting cap). */
  weight: number
  /**
   * The wakeup slot a previous deferral returned (`heldSlotAt`), or `null` on
   * the job's first attempt.
   */
  heldSlotAt: number | null
}

/** One job a planner wants a place in the in-flight ledger for. */
export type InFlightClaim = {
  jobId: string
  /** The job's planned start, in ms from now (its booked delay). */
  startsInMs: number
}

export type ClaimInFlightInput = {
  inboxId: string
  channel: ChannelType
  /** The sender asking (the broadcast id), counted in `activeSources` even before it books. */
  sourceId: string
  /** In handoff order; the granted claims are a prefix. */
  claims: readonly InFlightClaim[]
  /**
   * How many claims past their deadline to list (oldest first); default none.
   * They stay in the ledger and count against the room until renewed or
   * released.
   */
  expiredLimit?: number
}

export type InFlightRoom = {
  /** How many claims were granted: a prefix of `claims`. */
  granted: number
  /** Places still free after the grant. */
  room: number
  /** How many senders have demand on the inbox, the asking one included (0 without a policy). */
  activeSources: number
  /** The inbox is paused: a sender should hand it nothing until it ends. */
  paused: boolean
  /** Job ids of claims past their deadline, at most `expiredLimit`. */
  expiredJobIds: string[]
}

export type ReleaseInFlightInput = {
  inboxId: string
  channel: ChannelType
  jobIds: readonly string[]
}

type ScriptArgument = string | number

type InboxSendPacingClient = Redis & {
  bookInboxSends: (...args: ScriptArgument[]) => Promise<number[]>
  recordInboxFeedback: (...args: ScriptArgument[]) => Promise<unknown>
  admitInboxSend: (
    ...args: ScriptArgument[]
  ) => Promise<[string, number, number]>
  claimInboxInFlight: (
    ...args: ScriptArgument[]
  ) => Promise<[number, number, number, number, string[]]>
  releaseInboxInFlight: (...args: ScriptArgument[]) => Promise<unknown>
  renewInboxInFlight: (...args: ScriptArgument[]) => Promise<unknown>
}

const clientsWithPacingCommands = new WeakSet<Redis>()

/**
 * Registers the pacing scripts once per client with `defineCommand`, so each
 * call is an EVALSHA of a 40-byte hash (ioredis falls back to loading the
 * script on NOSCRIPT) instead of sending and hashing the whole script body,
 * mirroring distributed-store.ts and cas-store.ts.
 */
function withPacingCommands(client: Redis): InboxSendPacingClient {
  if (!clientsWithPacingCommands.has(client)) {
    client.defineCommand("bookInboxSends", {
      numberOfKeys: 3,
      lua: BOOK_SENDS_SCRIPT,
    })
    client.defineCommand("recordInboxFeedback", {
      numberOfKeys: 1,
      lua: RECORD_FEEDBACK_SCRIPT,
    })
    client.defineCommand("admitInboxSend", {
      numberOfKeys: 3,
      lua: ADMIT_SEND_SCRIPT,
    })
    client.defineCommand("claimInboxInFlight", {
      numberOfKeys: 3,
      lua: CLAIM_IN_FLIGHT_SCRIPT,
    })
    client.defineCommand("releaseInboxInFlight", {
      numberOfKeys: 1,
      lua: RELEASE_IN_FLIGHT_SCRIPT,
    })
    client.defineCommand("renewInboxInFlight", {
      numberOfKeys: 1,
      lua: RENEW_IN_FLIGHT_SCRIPT,
    })
    clientsWithPacingCommands.add(client)
  }
  return client as InboxSendPacingClient
}

/** The shared connection with the pacing commands registered on it. */
const pacingClient = async (): Promise<InboxSendPacingClient> =>
  withPacingCommands(await cacheConnections.useExisting())

const inboxSendKeys = (inboxId: string) => {
  const prefix = `inbox-send:{${inboxId}}`
  return {
    seconds: `${prefix}:seconds`,
    demand: `${prefix}:demand`,
    cap: `${prefix}:cap`,
    reservations: `${prefix}:reservations`,
    admission: `${prefix}:admission`,
    inFlight: `${prefix}:in-flight`,
  }
}

const recoveryArguments = (): number[] => [
  INBOX_SEND_RECOVERY_QUIET_MS,
  inboxSendRecovery.fresh.intervalMs,
  inboxSendRecovery.fresh.stepPerSecond,
  inboxSendRecovery.stale.intervalMs,
  inboxSendRecovery.stale.stepPerSecond,
]

/** The arguments every script that loads the cap state starts with. */
const currentStateArguments = (policy: InboxSendPacingPolicy): number[] => [
  policy.initialCapPerSecond,
  ...recoveryArguments(),
  INBOX_SEND_STATE_TTL_MS,
]

const spreadOnlyDelaysMs = (
  recipientCount: number,
  ratePerMinute: number,
): number[] => {
  const spacingMs = spreadSpacingMs(recipientCount, ratePerMinute)
  return Array.from({ length: recipientCount }, (_, index) =>
    Math.floor(index * spacingMs),
  )
}

/** A whole number of messages, at least 1 and at most the starting cap. */
const normalizeWeight = (weight: number, maxWeight: number): number =>
  Math.min(
    Math.max(Math.ceil(Number.isFinite(weight) ? weight : 1), 1),
    maxWeight,
  )

/**
 * Books the earliest per-second slots, within the next 70 s, for the
 * recipients of one source on one inbox, keeping the inbox under its adaptive
 * message-per-second cap. The cap is a share of demand: sources that together
 * want more than the cap are all scaled down by the same factor.
 *
 * A channel without a pacing policy has no cap, so its recipients are only
 * spread evenly over the window and Redis is not touched.
 *
 * Redis errors propagate: the caller must hand off nothing for that inbox.
 */
export async function bookSends(
  input: BookSendsInput,
): Promise<BookSendsResult> {
  const requested = input.weights
  const policy = findInboxSendPacingPolicy(input.channel)
  if (!policy) {
    return {
      paused: false,
      delaysMs: spreadOnlyDelaysMs(requested.length, input.ratePerMinute),
    }
  }
  const recipients = requested.map((weight) =>
    normalizeWeight(weight, policy.initialCapPerSecond),
  )
  const ratePerMinute = Math.max(1, Math.round(input.ratePerMinute))
  const meanWeight =
    recipients.length === 0
      ? 0
      : recipients.reduce((sum, weight) => sum + weight, 0) / recipients.length
  const demandPerMinute = Math.max(1, Math.round(ratePerMinute * meanWeight))
  const keys = inboxSendKeys(input.inboxId)
  const client = await pacingClient()
  const delaysMs: number[] = []
  const startedAt = Date.now()
  let offset = 0
  do {
    const sinceFirstCallMs = Date.now() - startedAt
    const chunk = recipients.slice(offset, offset + INBOX_SEND_SCRIPT_CHUNK)
    const [pausedFlag, ...chunkDelaysMs] = await client.bookInboxSends(
      keys.seconds,
      keys.demand,
      keys.cap,
      input.sourceId,
      recipients.length === 0 ? 0 : demandPerMinute,
      ratePerMinute,
      BROADCAST_DISPATCH_WINDOW_MS,
      INBOX_SEND_HORIZON_MS,
      INBOX_SEND_DEMAND_TTL_MS,
      INBOX_SEND_MAX_SOURCES,
      ...currentStateArguments(policy),
      recipients.length,
      offset,
      ...chunk,
    )
    if (pausedFlag === 1) {
      return { paused: true, delaysMs: [] }
    }
    // Each call measures its delays from its own Redis time: bring them to the first call's.
    delaysMs.push(...chunkDelaysMs.map((delayMs) => delayMs + sinceFirstCallMs))
    if (chunkDelaysMs.length < chunk.length) {
      break
    }
    offset += INBOX_SEND_SCRIPT_CHUNK
  } while (offset < recipients.length)
  return { paused: false, delaysMs }
}

/** A good reading is recorded at most once per interval per inbox in this process. */
const takeGoodFeedbackTurn = createKeyThrottle(
  INBOX_SEND_GOOD_FEEDBACK_INTERVAL_MS,
)

/**
 * Feeds what one send learned about the integration's budget into its adaptive
 * cap. Bad readings go in at once; good ones at most once a minute per inbox
 * per process. Channels without a pacing policy and signals that say nothing
 * (a success with no usage header) are ignored without a Redis call.
 */
export async function recordFeedback(
  input: RecordFeedbackInput,
): Promise<void> {
  const policy = findInboxSendPacingPolicy(input.channel)
  if (!policy) {
    return
  }
  const action = resolveFeedbackAction(input.signal)
  if (!(action && (action.isBad || takeGoodFeedbackTurn(input.inboxId)))) {
    return
  }
  const client = await pacingClient()
  await client.recordInboxFeedback(
    inboxSendKeys(input.inboxId).cap,
    policy.initialCapPerSecond,
    action.isBad ? 1 : 0,
    action.hasHeader ? 1 : 0,
    action.capFactor,
    Math.ceil(action.pauseMs),
    INBOX_SEND_MIN_CAP_PER_SECOND,
    INBOX_SEND_CUT_COOLDOWN_MS,
    ...recoveryArguments(),
    INBOX_SEND_STATE_TTL_MS,
  )
}

/**
 * The gate a broadcast job passes once, at its start, before any side effect.
 * Admits it when the inbox's committed pace (at the CURRENT cap) has room;
 * otherwise defers it with a wakeup time, see `DeferredSend`. A held slot only
 * schedules the wakeup: on wake the job is checked again. A channel without a
 * pacing policy is always admitted and Redis is not touched.
 *
 * The caller defers with `job.moveToDelayed(Date.now() + retryInMs, token)`
 * and stores `heldSlotAt` for the next attempt. Redis errors propagate.
 */
export async function admitSend(
  input: AdmitSendInput,
): Promise<AdmitSendResult> {
  const policy = findInboxSendPacingPolicy(input.channel)
  if (!policy) {
    return { outcome: "admitted" }
  }
  const keys = inboxSendKeys(input.inboxId)
  const client = await pacingClient()
  const reply = await client.admitInboxSend(
    keys.cap,
    keys.reservations,
    keys.admission,
    ...currentStateArguments(policy),
    normalizeWeight(input.weight, policy.initialCapPerSecond),
    INBOX_SEND_ADMISSION_BURST,
    input.heldSlotAt ?? 0,
    INBOX_SEND_ADMISSION_EARLY_TOLERANCE_MS,
    INBOX_SEND_HORIZON_MS,
    INBOX_SEND_ADMISSION_TTL_MS,
  )
  return parseAdmitSendReply(reply)
}

/**
 * Claims places in the inbox's in-flight ledger for jobs about to be enqueued,
 * before the enqueue. The ledger bounds how many broadcast jobs wait on one
 * inbox (about 70 s of sending at the current cap); it does not limit the
 * rate, the gate does. One atomic call grants a prefix of `claims` (claiming
 * an id twice is harmless) and can list the claims past their deadline: those
 * keep their place until `renewInFlight` or `releaseInFlight`. Pass no claims to read
 * the room, the number of active senders and whether the inbox is paused. A channel without a pacing policy grants everything and reports
 * unlimited room, without touching Redis.
 *
 * The window counts jobs, not messages (ZCARD, no per-job weight to keep in
 * step), sized as cap x 70 s / an assumed mean weight of 1.5.
 */
export async function claimInFlight(
  input: ClaimInFlightInput,
): Promise<InFlightRoom> {
  const policy = findInboxSendPacingPolicy(input.channel)
  if (!policy) {
    return {
      granted: input.claims.length,
      room: Number.POSITIVE_INFINITY,
      activeSources: 0,
      paused: false,
      expiredJobIds: [],
    }
  }
  const keys = inboxSendKeys(input.inboxId)
  const client = await pacingClient()
  let grantedTotal = 0
  let offset = 0
  let chunkLength = 0
  let reply: Awaited<ReturnType<typeof client.claimInboxInFlight>>
  do {
    const chunk = input.claims.slice(offset, offset + INBOX_SEND_SCRIPT_CHUNK)
    reply = await client.claimInboxInFlight(
      keys.cap,
      keys.inFlight,
      keys.demand,
      ...currentStateArguments(policy),
      INBOX_SEND_HORIZON_MS,
      INBOX_SEND_CLAIM_MEAN_WEIGHT,
      INBOX_SEND_CLAIM_GRACE_MS,
      chunk.length,
      ...chunk.map((claim) =>
        Math.max(
          0,
          Math.ceil(Number.isFinite(claim.startsInMs) ? claim.startsInMs : 0),
        ),
      ),
      ...chunk.map((claim) => claim.jobId),
      input.sourceId,
      Math.max(0, Math.floor(input.expiredLimit ?? 0)),
      INBOX_SEND_LEDGER_IDLE_TTL_MS,
    )
    chunkLength = chunk.length
    grantedTotal += reply[0]
    offset += INBOX_SEND_SCRIPT_CHUNK
  } while (reply[0] === chunkLength && offset < input.claims.length)
  const [, room, activeSources, pausedFlag, expiredJobIds] = reply
  return {
    granted: grantedTotal,
    room,
    activeSources,
    paused: pausedFlag === 1,
    expiredJobIds,
  }
}

/**
 * Gives claimed places back when a job reaches any terminal state (done,
 * failed for good, skipped, removed) or was claimed but never enqueued.
 * Idempotent: releasing an id twice, or one that already expired, is a no-op.
 */
export async function releaseInFlight(
  input: ReleaseInFlightInput,
): Promise<void> {
  if (input.jobIds.length === 0 || !findInboxSendPacingPolicy(input.channel)) {
    return
  }
  const client = await pacingClient()
  await client.releaseInboxInFlight(
    inboxSendKeys(input.inboxId).inFlight,
    INBOX_SEND_LEDGER_IDLE_TTL_MS,
    ...input.jobIds,
  )
}

/**
 * Pushes the deadline of claims whose jobs are still queued to now plus the
 * grace, so a long outage does not free their places. Only ids still in the
 * ledger are touched (a released id is never brought back).
 */
export async function renewInFlight(
  input: ReleaseInFlightInput,
): Promise<void> {
  if (input.jobIds.length === 0 || !findInboxSendPacingPolicy(input.channel)) {
    return
  }
  const client = await pacingClient()
  await client.renewInboxInFlight(
    inboxSendKeys(input.inboxId).inFlight,
    INBOX_SEND_CLAIM_GRACE_MS,
    INBOX_SEND_LEDGER_IDLE_TTL_MS,
    ...input.jobIds,
  )
}
