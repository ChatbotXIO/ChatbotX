import { logger } from "../logger"
import {
  type OwnerEvidence,
  resolveTakeBackDecision,
  type TakeBackReason,
} from "../thread-control/owner-evidence"
import { META_BUSINESS_AGENT_ADAPTERS } from "./adapters"
import type { TakeCapabilityState } from "./adapters/types"
import {
  findTarget,
  META_BUSINESS_AGENT_LOCKS,
  type MetaBusinessAgentRequest,
  runLocked,
} from "./runtime"

/** The stored routing answer is trusted for this long; older, it is refreshed first. */
export const ROUTING_SNAPSHOT_MAX_AGE_MS = 6 * 60 * 60 * 1000
/** One bounded refresh before a take is refused for a stale answer. */
export const ROUTING_REFRESH_TIMEOUT_MS = 10_000
/**
 * A refresh that failed this recently is not tried again inline: while Meta or
 * the token stays broken that would be one call (up to 10 s) per customer
 * message. The decision fails closed and the deduped background refresh retries.
 */
export const ROUTING_REFRESH_BACKOFF_MS = 60 * 1000

/** The request a take-back decision is made for (no provider gateway: nothing here calls Meta directly). */
type AutoTakeRequest = Pick<MetaBusinessAgentRequest, "workspaceId" | "inboxId">

/**
 * The channel-side jobs the gate needs, injected by the caller: business never
 * imports the channel's provider package (same split as `FetchRoutingRoles`).
 */
export type RoutingRefreshPorts = {
  /**
   * Re-reads the roles from the provider and stores them, resolving once stored.
   * Must record a failure (`lastSyncFailedAt`) itself, as the stock WhatsApp sync does.
   */
  refreshRoutingRoles: (request: AutoTakeRequest) => Promise<void>
  /** Queues the same refresh in the background (the inline one failed or timed out). */
  queueRoutingRefresh: (request: AutoTakeRequest) => Promise<void>
}

const AUTO_TAKE_GATE_REASONS = [
  "allowed",
  "suspended",
  "noTakeRole",
  "snapshotUnavailable",
] as const
export type AutoTakeGateReason = (typeof AUTO_TAKE_GATE_REASONS)[number]

/** Whether ChatbotX may take a thread right now, and why not. */
export type AutoTakeGate = {
  allowed: boolean
  reason: AutoTakeGateReason
}

const gate = (reason: AutoTakeGateReason): AutoTakeGate => ({
  allowed: reason === "allowed",
  reason,
})

/** Fresh: checked within 6 h and no failed check since. */
export const isRoutingSnapshotFresh = (
  state: TakeCapabilityState,
  now: Date,
): boolean => {
  if (state.checkedAt === null) {
    return false
  }
  const isFailedSince =
    state.lastSyncFailedAt !== null &&
    state.lastSyncFailedAt.getTime() > state.checkedAt.getTime()
  return (
    !isFailedSince &&
    now.getTime() - state.checkedAt.getTime() < ROUTING_SNAPSHOT_MAX_AGE_MS
  )
}

/**
 * A refresh is due when the answer is not fresh, or Meta refused a take after
 * it was stored (only a LATER answer can lift the suspension). A suspension that
 * a fresher answer already confirmed needs no call: it would repeat itself.
 */
export const needsRoutingRefresh = (
  state: TakeCapabilityState,
  now: Date,
): boolean =>
  !isRoutingSnapshotFresh(state, now) ||
  (state.suspendedAt !== null &&
    state.checkedAt !== null &&
    state.checkedAt.getTime() < state.suspendedAt.getTime())

/** The gate on a snapshot that already had its chance to be refreshed. */
export const evaluateAutoTakeGate = (
  state: TakeCapabilityState | null,
  now: Date,
): AutoTakeGate => {
  if (state === null || !isRoutingSnapshotFresh(state, now)) {
    return gate("snapshotUnavailable")
  }
  if (state.suspendedAt !== null) {
    return gate("suspended")
  }
  return gate(state.canTake ? "allowed" : "noTakeRole")
}

class RoutingRefreshTimeout extends Error {
  constructor() {
    super("Routing roles refresh timed out")
  }
}

const withTimeout = async (
  work: Promise<void>,
  timeoutMs: number,
): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RoutingRefreshTimeout()), timeoutMs)
  })
  try {
    await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}

type TakeCapabilityReader = (
  request: AutoTakeRequest,
) => Promise<TakeCapabilityState | null>

/** The channel's stored routing answer: read it, and mark that a check failed beside it. */
type RoutingStore = {
  read: TakeCapabilityReader
  markSyncFailed: (request: AutoTakeRequest, failedAt: Date) => Promise<void>
}

/** The verdict, and the answer it was reached on (the refreshed one when a refresh happened). */
type GateOutcome = {
  verdict: AutoTakeGate
  state: TakeCapabilityState | null
}

const isRefreshRecentlyFailed = (
  state: TakeCapabilityState,
  now: Date,
): boolean =>
  state.lastSyncFailedAt !== null &&
  now.getTime() - state.lastSyncFailedAt.getTime() < ROUTING_REFRESH_BACKOFF_MS

/**
 * The one inline refresh of a number, under its lock. A decision that waited
 * for the lock re-reads first: it reuses the answer the holder stored, and
 * does not call Meta again when that attempt just failed (the outer check
 * already queued the background refresh).
 */
const refreshRoutingOnce = (
  request: AutoTakeRequest,
  ports: RoutingRefreshPorts,
  store: RoutingStore,
  now: Date,
): Promise<TakeCapabilityState | null> =>
  runLocked(
    META_BUSINESS_AGENT_LOCKS.routingRefresh(request.inboxId),
    async () => {
      const current = await store.read(request)
      if (
        current !== null &&
        (!needsRoutingRefresh(current, now) ||
          isRefreshRecentlyFailed(current, now))
      ) {
        return current
      }
      try {
        await withTimeout(
          ports.refreshRoutingRoles(request),
          ROUTING_REFRESH_TIMEOUT_MS,
        )
      } catch (err) {
        if (err instanceof RoutingRefreshTimeout) {
          // The sync keeps running and has recorded nothing yet: mark the failure
          // before the lock is released, so waiters take the backoff path.
          await markSyncFailedQuietly(request, store)
        }
        throw err
      }
      return await store.read(request)
    },
  )

const markSyncFailedQuietly = async (
  request: AutoTakeRequest,
  store: RoutingStore,
): Promise<void> => {
  try {
    await store.markSyncFailed(request, new Date())
  } catch (err) {
    logger.warn(
      { err, inboxId: request.inboxId },
      "Could not record a timed out routing roles refresh",
    )
  }
}

/**
 * The gate on an already read answer: at most one refresh (none within a
 * minute of a failed one: the queued, deduped refresh is asked instead), then
 * the verdict.
 */
const gateOnState = async (
  request: AutoTakeRequest,
  ports: RoutingRefreshPorts,
  store: RoutingStore,
  first: TakeCapabilityState | null,
  now: Date,
): Promise<GateOutcome> => {
  if (first === null || !needsRoutingRefresh(first, now)) {
    return { verdict: evaluateAutoTakeGate(first, now), state: first }
  }
  if (isRefreshRecentlyFailed(first, now)) {
    await queueRefreshQuietly(request, ports)
    return { verdict: evaluateAutoTakeGate(first, now), state: first }
  }
  let state: TakeCapabilityState | null = first
  try {
    state = await refreshRoutingOnce(request, ports, store, now)
  } catch (err) {
    logger.warn(
      { err, inboxId: request.inboxId },
      "Routing roles refresh before an automatic take failed; failing closed",
    )
    await queueRefreshQuietly(request, ports)
  }
  return { verdict: evaluateAutoTakeGate(state, now), state }
}

/** The routing store of the inbox's channel, `null` when the inbox has no connected number. */
const findRoutingStore = async (
  request: AutoTakeRequest,
): Promise<RoutingStore | null> => {
  const target = await findTarget(request)
  if (!target) {
    return null
  }
  const adapter = META_BUSINESS_AGENT_ADAPTERS[target.channel]
  return {
    read: (ref) => adapter.readTakeCapability(ref),
    markSyncFailed: (ref, failedAt) =>
      adapter.markRoutingSyncFailed({ ...ref, failedAt }),
  }
}

export const queueRefreshQuietly = async (
  request: AutoTakeRequest,
  ports: Pick<RoutingRefreshPorts, "queueRoutingRefresh">,
): Promise<void> => {
  try {
    await ports.queueRoutingRefresh(request)
  } catch (err) {
    logger.warn(
      { err, inboxId: request.inboxId },
      "Could not queue a routing roles refresh",
    )
  }
}

export type AutoTakeReason = TakeBackReason | AutoTakeGateReason

/** The final answer before an automatic take. */
export type AutoTakeResolution = {
  take: boolean
  reason: AutoTakeReason
  /**
   * True when a take that evidence allows is blocked by ChatbotX's own routing
   * state (stale snapshot, missing role, suspension): the thread is flagged so
   * a person answers, and the panel says ChatbotX cannot take chats back here.
   */
  isFlagged: boolean
}

type ResolveAutoTakeInput = {
  request: AutoTakeRequest
  ports: RoutingRefreshPorts
  evidence: OwnerEvidence
  customerMessageAt: Date
  now?: Date
}

/**
 * Immediately before every automatic take (agent off, and test-only with no reply
 * seen): the owner-evidence rule first, which needs no call; only a take it
 * allows reaches the routing gate (which may refresh once).
 */
export const resolveAutoTake = async (
  input: ResolveAutoTakeInput,
): Promise<AutoTakeResolution> => {
  const now = input.now ?? new Date()
  const store = await findRoutingStore(input.request)
  const first = store ? await store.read(input.request) : null
  const decideOn = (state: TakeCapabilityState | null) =>
    resolveTakeBackDecision({
      evidence: input.evidence,
      customerMessageAt: input.customerMessageAt,
      ownRoles: state?.heldRoles ?? [],
    })
  const firstDecision = decideOn(first)
  // A "do not take" on an answer that needs no refresh is final: no Meta call.
  const isFirstFinal = first === null || !needsRoutingRefresh(first, now)
  if (!firstDecision.take && isFirstFinal) {
    return { take: false, reason: firstDecision.reason, isFlagged: false }
  }
  if (!store) {
    return { take: false, reason: "snapshotUnavailable", isFlagged: true }
  }
  const { verdict, state } = await gateOnState(
    input.request,
    input.ports,
    store,
    first,
    now,
  )
  // The roles the owner is judged against are the refreshed ones, not the stale ones.
  const decision = decideOn(state)
  if (!decision.take) {
    return { take: false, reason: decision.reason, isFlagged: false }
  }
  return verdict.allowed
    ? { take: true, reason: decision.reason, isFlagged: false }
    : { take: false, reason: verdict.reason, isFlagged: true }
}
