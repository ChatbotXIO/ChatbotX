import { z } from "zod"

/**
 * Channel-agnostic "who owns this conversation thread" model (WhatsApp
 * Conversation Routing today; Messenger handover can reuse it). Every rule
 * lives here so the worker, the business service and the builder cannot drift.
 */

export const threadControlStates = z.enum(["owned", "standby", "idle"])
export type ThreadControlState = z.infer<typeof threadControlStates>

export const threadControlRoles = z.enum([
  "ai_agent",
  "ctwa",
  "customer_service",
  "escalation",
  "marketing",
  "utility",
])
export type ThreadControlRole = z.infer<typeof threadControlRoles>

export const threadControlActions = z.enum(["take", "release", "pass"])
export type ThreadControlAction = z.infer<typeof threadControlActions>

/**
 * Where the stored `threadOwnerRole` of a contact inbox came from. Only a
 * `metaEvent` or an `ourAction` is proof of the owner; `inferredLiveEveryone`
 * was guessed while the agent answered everyone.
 */
export const threadOwnerRoleSources = z.enum([
  "metaEvent",
  "ourAction",
  "inferredLiveEveryone",
])
export type ThreadOwnerRoleSource = z.infer<typeof threadOwnerRoleSources>

/** The stored owner label with where it came from and when it was last observed. */
export type OwnerRoleProvenance = {
  source: ThreadOwnerRoleSource
  observedAt: Date
}

/** Why ChatbotX took a thread back automatically. */
export const threadRecoveryReasons = z.enum(["agentOff", "testOnlyNoReply"])
export type ThreadRecoveryReason = z.infer<typeof threadRecoveryReasons>

/**
 * Written with every automatic take: the reason, and the ownership version
 * (`threadControlUpdatedAt`, ISO string as it went through JSON; `null` when the
 * thread had never observed routing) of the thread that was taken. A replay is
 * allowed only while the thread still carries our take.
 */
export const threadRecoverySchema = z.object({
  recoveryReason: threadRecoveryReasons,
  takenThreadControlUpdatedAt: z.string().nullable(),
})
export type ThreadRecovery = z.infer<typeof threadRecoverySchema>

/**
 * How the channel provider's business AI left an `owned` thread, kept for the
 * length of that ownership episode: `turnedOff` = we took it back after the AI
 * was confirmed off, `handedOver` = the AI handed it back to this app. `null` =
 * neither (never AI-owned, or a different owner took it since).
 */
export const threadAiExitReasons = z.enum(["turnedOff", "handedOver"])
export type ThreadAiExitReason = z.infer<typeof threadAiExitReasons>

/**
 * What a transition does to `threadAiExitReason`. The value is decided by the
 * UPDATE itself from the row it replaces, so two interleaved writers can never
 * apply an outcome computed from a row that has since changed:
 * - an exact redelivery (same event, same time) keeps the stored value;
 * - `keepWhileOwned`: activity on the thread keeps the stored value while the
 *   current row is an unexpired owned thread, otherwise it clears;
 * - `requiresStoredAiOwner`: the value is written only while the current row is
 *   an unexpired standby held by an AI role that Meta or we named (a hand-back
 *   whose payload named no previous owner), otherwise it clears;
 * - otherwise `reason` is written as is (null clears).
 */
export type ThreadAiExitDecision = {
  reason: ThreadAiExitReason | null
  keepWhileOwned?: boolean
  requiresStoredAiOwner?: boolean
}

/**
 * Outcome of the "no reply seen" watch on a contact inbox: `pending` while the
 * 5 minute window runs, then `autoTaken` (we took the thread) or `flagged`
 * (a take was not allowed). `null` = no watch.
 */
export const aiReplyWatchOutcomes = z.enum(["pending", "autoTaken", "flagged"])
export type AiReplyWatchOutcome = z.infer<typeof aiReplyWatchOutcomes>

/** Meta caps the free-form handover `metadata` note at 2000 characters. */
export const THREAD_CONTROL_METADATA_MAX_LENGTH = 2000

export const threadControlEvents = z.enum([
  // We got the user's message as owner (Meta: the receiver becomes owner).
  "inboundReceived",
  // We got the user's message on standby.
  "standbyReceived",
  // Meta handed the thread to us.
  "controlPassed",
  // Someone took the thread from us.
  "controlTaken",
  // Our own thread_control calls.
  "taken",
  "released",
  "passed",
  // Our Service send succeeded on a non-owned thread (implicit take).
  "serviceSent",
  // Meta rejected our Service send for ownership.
  "serviceRejected",
])
export type ThreadControlEvent = z.infer<typeof threadControlEvents>

/** Strategy map: every event has exactly one resulting state. */
export const THREAD_CONTROL_TRANSITIONS: Record<
  ThreadControlEvent,
  ThreadControlState
> = {
  inboundReceived: "owned",
  controlPassed: "owned",
  taken: "owned",
  serviceSent: "owned",
  standbyReceived: "standby",
  controlTaken: "standby",
  passed: "standby",
  serviceRejected: "standby",
  released: "idle",
}

/** A thread returns to idle after 24h of WhatsApp-user inactivity. */
export const THREAD_IDLE_AFTER_MS = 24 * 60 * 60 * 1000
/**
 * Owner evidence older than this, measured from the customer's latest message,
 * is no evidence (see `resolveTakeBackDecision`; the inbox filter's SQL twin is
 * `isOwnerEvidenceFreshSql`).
 */
export const OWNER_EVIDENCE_WINDOW_MS = 24 * 60 * 60 * 1000
/** An inbox counts as multi-responder while routing traffic was seen within this window. */
export const THREAD_CONTROL_INBOX_ACTIVE_MS = 30 * 24 * 60 * 60 * 1000
/** Refresh `Inbox.threadControlSeenAt` at most once per this interval. */
export const THREAD_CONTROL_SEEN_REFRESH_MS = 24 * 60 * 60 * 1000

/** True while routing traffic was seen on the inbox within the active window. */
export function isInboxThreadControlActive(
  seenAt: Date | null,
  now: Date,
): boolean {
  if (!seenAt) {
    return false
  }
  return now.getTime() - seenAt.getTime() < THREAD_CONTROL_INBOX_ACTIVE_MS
}

/**
 * Total order used only to break a same-timestamp tie, lowest first. Meta's
 * explicit handovers outrank our own calls, which outrank inferred states.
 */
export const THREAD_CONTROL_EVENT_PRECEDENCE: readonly ThreadControlEvent[] = [
  "inboundReceived",
  "standbyReceived",
  "serviceSent",
  "serviceRejected",
  "passed",
  "released",
  "taken",
  "controlPassed",
  "controlTaken",
]

/** Events that lose a tie against `event` (strictly lower precedence). */
export function eventsOutrankedBy(
  event: ThreadControlEvent,
): ThreadControlEvent[] {
  const rank = THREAD_CONTROL_EVENT_PRECEDENCE.indexOf(event)
  return THREAD_CONTROL_EVENT_PRECEDENCE.slice(0, Math.max(rank, 0))
}

/**
 * A stored owned/standby state is idle once 24h passed since the latest of the
 * last user message and the last applied transition (`threadControlUpdatedAt`).
 * Measuring from the transition too matters when standby visibility is off:
 * a `controlTaken`/`controlPassed` can arrive on a thread whose last seen user
 * message is old, and must not resolve to idle immediately. Idle is computed,
 * never written by a cron. `null` = routing never observed; with no reference
 * time the stored state is kept.
 */
export function resolveThreadControlState(input: {
  state: ThreadControlState | null
  lastIncomingMessageAt: Date | null
  threadControlUpdatedAt: Date | null
  /**
   * When the channel says the non-owned thread expires (Messenger). When set it
   * REPLACES the 24h fallback; `null`/absent (every WhatsApp row, and a thread
   * not yet synced) runs the unchanged 24h-since-activity rule below.
   */
  threadOwnerExpiresAt?: Date | null
  now: Date
}): ThreadControlState | null {
  const {
    state,
    lastIncomingMessageAt,
    threadControlUpdatedAt,
    threadOwnerExpiresAt,
    now,
  } = input
  if (state === null || state === "idle") {
    return state
  }
  if (threadOwnerExpiresAt != null) {
    return now.getTime() >= threadOwnerExpiresAt.getTime() ? "idle" : state
  }
  const times = [lastIncomingMessageAt, threadControlUpdatedAt]
    .filter((time): time is Date => time !== null)
    .map((time) => time.getTime())
  if (times.length === 0) {
    return state
  }
  return now.getTime() - Math.max(...times) >= THREAD_IDLE_AFTER_MS
    ? "idle"
    : state
}

/** Only a known foreign owner blocks a Service send; templates, idle, owned and null go to Meta. */
export function isServiceSendBlocked(input: {
  state: ThreadControlState | null
  lastIncomingMessageAt: Date | null
  threadControlUpdatedAt: Date | null
  threadOwnerExpiresAt?: Date | null
  isTemplateMessage: boolean
  now: Date
}): boolean {
  if (input.isTemplateMessage) {
    return false
  }
  return resolveThreadControlState(input) === "standby"
}

/** Meta webhook timestamps have second resolution. */
export const THREAD_CONTROL_TIMESTAMP_RESOLUTION_MS = 1000

/**
 * The `occurredAt` of an event WE originate (take/release/pass, a Service
 * send, a rejected send). Truncated to whole seconds like Meta's timestamps, so
 * a Meta handover in the same second still wins the tie by precedence instead
 * of losing to our sub-second clock (e.g. our take at T+400ms vs a
 * `control_taken` stamped T).
 */
export function toThreadControlTimestamp(date: Date): Date {
  const ms = date.getTime()
  return new Date(ms - (ms % THREAD_CONTROL_TIMESTAMP_RESOLUTION_MS))
}

/** A timestamp as stored (Date), serialized through a job payload (ISO string) or absent. */
type StoredTimestamp = Date | string | null | undefined

const toDateOrNull = (value: StoredTimestamp): Date | null =>
  value ? new Date(value) : null

/**
 * The routing columns of a contact inbox, normalized for the rules above. A
 * row handed in from a queued job went through JSON (timestamps are ISO
 * strings), and a row that predates the routing columns has them `undefined`,
 * which reads as "routing never observed" (`null`).
 */
export function readThreadControlColumns(row: {
  threadControlState?: ThreadControlState | null
  lastIncomingMessageAt?: StoredTimestamp
  threadControlUpdatedAt?: StoredTimestamp
  threadOwnerExpiresAt?: StoredTimestamp
}): {
  state: ThreadControlState | null
  lastIncomingMessageAt: Date | null
  threadControlUpdatedAt: Date | null
  threadOwnerExpiresAt: Date | null
} {
  return {
    state: row.threadControlState ?? null,
    lastIncomingMessageAt: toDateOrNull(row.lastIncomingMessageAt),
    threadControlUpdatedAt: toDateOrNull(row.threadControlUpdatedAt),
    threadOwnerExpiresAt: toDateOrNull(row.threadOwnerExpiresAt),
  }
}

/**
 * The roles a channel says THIS app holds on a routed number (WhatsApp
 * `GET /{phone_number_id}/routing_roles`). Meta's values: `calls`, `ctwa`,
 * `customer_service`, `escalation`, `marketing`, `utility` (`ai_agent` is never
 * returned). Kept as strings: a role Meta adds later is stored, not dropped.
 */
export const routingRolesSnapshotSchema = z.object({
  /** `false` when the channel says conversation routing is off for the number. */
  enabled: z.boolean(),
  roles: z.array(z.string()),
  /** Whether the business granted this app standby (listen-only) access. */
  isStandby: z.boolean(),
  /** ISO time of the last successful check. */
  checkedAt: z.string(),
  /**
   * ISO time of the last FAILED check, kept beside the last good answer. A
   * snapshot is fresh only while no failure is newer than `checkedAt`; the next
   * successful check replaces the whole snapshot, so it clears itself.
   */
  lastSyncFailedAt: z.string().optional(),
})
export type RoutingRolesSnapshot = z.infer<typeof routingRolesSnapshotSchema>

/**
 * Whether this app may `take` a thread, read from its stored roles. Only the
 * escalation partner can take (Meta error 2494191 otherwise). `unknown` =
 * never checked, or routing off: the caller lets the channel decide.
 */
export const threadTakePermissions = z.enum(["allowed", "forbidden", "unknown"])
export type ThreadTakePermission = z.infer<typeof threadTakePermissions>

export function resolveThreadTakePermission(
  snapshot: RoutingRolesSnapshot | null,
): ThreadTakePermission {
  if (!snapshot?.enabled) {
    return threadTakePermissions.enum.unknown
  }
  return snapshot.roles.includes(threadControlRoles.enum.escalation)
    ? threadTakePermissions.enum.allowed
    : threadTakePermissions.enum.forbidden
}

/** An unknown (future) Meta role is stored as null, never rejected. */
export function parseThreadControlRole(
  value: unknown,
): ThreadControlRole | null {
  const parsed = threadControlRoles.safeParse(value)
  return parsed.success ? parsed.data : null
}
