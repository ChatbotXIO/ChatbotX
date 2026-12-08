import {
  type OwnerRoleProvenance,
  readThreadControlColumns,
  type ThreadControlEvent,
  type ThreadControlRole,
  type ThreadOwnerRoleSource,
  type ThreadRecovery,
  threadControlRoles,
} from "@chatbotx.io/database/partials"
import type { ContactInboxModel } from "@chatbotx.io/database/types"
import type { RecordThreadControlEventInput } from "./service"

/**
 * Owner evidence: which role ChatbotX last OBSERVED holding a thread, and how.
 * No API reports a thread's current owner, so this is history, never proof of
 * the present owner. It is observed when Meta names the new owner in a
 * `control_taken` / `control_passed`, and when our own `pass` is accepted; a
 * label guessed while the agent answered everyone is `inferredLiveEveryone`.
 * Every applied transition overwrites the label, so the stored columns always
 * hold the NEWEST evidence ("newest event wins").
 */

/** Evidence older than this, measured from the customer's latest message, is no evidence. */
export const OWNER_EVIDENCE_WINDOW_MS = 24 * 60 * 60 * 1000

/** What a transition records as the source of the role it stores; no entry = no provenance. */
const OWNER_ROLE_SOURCE_BY_EVENT: Partial<
  Record<ThreadControlEvent, ThreadOwnerRoleSource>
> = {
  controlPassed: "metaEvent",
  controlTaken: "metaEvent",
  taken: "ourAction",
  passed: "ourAction",
  released: "ourAction",
}

/**
 * The provenance an applied event stores with its owner role: the source its
 * event type implies, stamped with the event time. A transition that leaves no
 * named role (we own the thread, it is idle, or the owner is unknown) stores
 * none, so no stale label outlives the role it described.
 */
export const defaultOwnerRoleProvenance = (
  event: ThreadControlEvent,
  ownerRole: ThreadControlRole | null,
  occurredAt: Date,
): OwnerRoleProvenance | null => {
  const source = OWNER_ROLE_SOURCE_BY_EVENT[event]
  return ownerRole !== null && source !== undefined
    ? { source, observedAt: occurredAt }
    : null
}

/** An owner label guessed from the agent's state, never proof; stamped when it was guessed. */
export const inferredOwnerRoleProvenance = (
  observedAt: Date,
): OwnerRoleProvenance => ({ source: "inferredLiveEveryone", observedAt })

/** A label observed from the channel itself (its own owner answer, or a named standby owner). */
export const observedOwnerRoleProvenance = (
  observedAt: Date,
): OwnerRoleProvenance => ({ source: "metaEvent", observedAt })

/** The provenance stored on a row, `null` for an unlabelled one (a row without a source is unknown). */
export const readOwnerRoleProvenance = (
  row: Pick<
    ContactInboxModel,
    "threadOwnerRoleSource" | "threadOwnerRoleObservedAt"
  >,
): OwnerRoleProvenance | null =>
  row.threadOwnerRoleSource && row.threadOwnerRoleObservedAt
    ? {
        source: row.threadOwnerRoleSource,
        observedAt: new Date(row.threadOwnerRoleObservedAt),
      }
    : null

/** The last observed owner evidence of a thread; `role` null = nothing known. */
export type OwnerEvidence = {
  role: ThreadControlRole | null
  source: ThreadOwnerRoleSource | null
  observedAt: Date | null
}

/** What the rule concludes about the evidence's owner. */
type EvidenceOwnerClass = "ai" | "other"

/**
 * The AI agent is the only role a take-back targets; every other role Meta can
 * name is a different responder. A role ChatbotX itself holds is excluded before
 * this table is read (it is "ours", not another owner).
 */
const EVIDENCE_OWNER_CLASS: Record<ThreadControlRole, EvidenceOwnerClass> = {
  ai_agent: "ai",
  ctwa: "other",
  customer_service: "other",
  escalation: "other",
  marketing: "other",
  utility: "other",
}

const NO_EVIDENCE: OwnerEvidence = {
  role: null,
  source: null,
  observedAt: null,
}

/**
 * The evidence a row carries. A row without a source is unknown, except a
 * non-AI role from before provenance (see below).
 */
export const ownerEvidenceOf = (
  row: Pick<
    ContactInboxModel,
    | "threadOwnerRole"
    | "threadOwnerRoleSource"
    | "threadOwnerRoleObservedAt"
    | "threadControlUpdatedAt"
  >,
): OwnerEvidence => {
  const role = threadControlRoles.safeParse(row.threadOwnerRole)
  const provenance = readOwnerRoleProvenance(row)
  if (!role.success) {
    return NO_EVIDENCE
  }
  if (provenance) {
    return {
      role: role.data,
      source: provenance.source,
      observedAt: provenance.observedAt,
    }
  }
  // A row labelled before provenance existed: only a Meta event ever named a
  // non-AI role (the AI label could also be inferred, so it stays unknown), and
  // the row's own version time is when that event was applied.
  if (
    EVIDENCE_OWNER_CLASS[role.data] === "other" &&
    row.threadControlUpdatedAt
  ) {
    return {
      role: role.data,
      source: "metaEvent",
      observedAt: new Date(row.threadControlUpdatedAt),
    }
  }
  return NO_EVIDENCE
}

export const TAKE_BACK_REASONS = [
  "aiAgentOwner",
  "ownRoleOwner",
  "noEvidence",
  "staleEvidence",
  "otherOwner",
] as const
export type TakeBackReason = (typeof TAKE_BACK_REASONS)[number]

/** The decision and the one reason behind it. */
export type TakeBackDecision = {
  take: boolean
  reason: TakeBackReason
}

/** Which way each reason decides: only a clear other owner stops a take. */
const TAKE_BY_REASON: Record<TakeBackReason, boolean> = {
  aiAgentOwner: true,
  ownRoleOwner: true,
  noEvidence: true,
  staleEvidence: true,
  otherOwner: false,
}

const decide = (reason: TakeBackReason): TakeBackDecision => ({
  take: TAKE_BY_REASON[reason],
  reason,
})

type ResolveTakeBackDecisionInput = {
  evidence: OwnerEvidence
  /** The customer's latest message: the window ends here and reaches back 24 h. */
  customerMessageAt: Date
  /** The roles ChatbotX holds on the number: a thread one of them owns is ours. */
  ownRoles: readonly string[]
}

/**
 * The one owner-evidence rule, applied immediately before every automatic take
 * (agent switched off, and test-only with no reply seen). "Unclear whose chat it
 * is: take it back; clear: handle it correctly."
 *
 * - another role than the AI named by evidence from the last 24 h: do NOT take;
 * - the AI agent named (a Meta event, our own pass, or inferred while it
 *   answered everyone): take;
 * - no evidence, or older than 24 h: take.
 */
export const resolveTakeBackDecision = (
  input: ResolveTakeBackDecisionInput,
): TakeBackDecision => {
  const { role, observedAt } = input.evidence
  if (role === null || observedAt === null) {
    return decide("noEvidence")
  }
  const ageMs = input.customerMessageAt.getTime() - observedAt.getTime()
  if (ageMs > OWNER_EVIDENCE_WINDOW_MS) {
    return decide("staleEvidence")
  }
  if (input.ownRoles.includes(role)) {
    return decide("ownRoleOwner")
  }
  return decide(
    EVIDENCE_OWNER_CLASS[role] === "ai" ? "aiAgentOwner" : "otherOwner",
  )
}

/** The `threadRecovery` an automatic take stores: why, and the thread version it took. */
export const buildThreadRecovery = (
  recoveryReason: ThreadRecovery["recoveryReason"],
  takenThreadControlUpdatedAt: Date | null,
): ThreadRecovery => ({
  recoveryReason,
  takenThreadControlUpdatedAt:
    takenThreadControlUpdatedAt?.toISOString() ?? null,
})

export const resolveOwnerRoleProvenance = (
  input: Pick<
    RecordThreadControlEventInput,
    "event" | "occurredAt" | "ownerRoleProvenance"
  >,
  ownerRole: ThreadControlRole | null,
): OwnerRoleProvenance | null =>
  input.ownerRoleProvenance === undefined
    ? defaultOwnerRoleProvenance(input.event, ownerRole, input.occurredAt)
    : input.ownerRoleProvenance

/**
 * An automatic take records the version it took: the row as read before the
 * take. A retry of that same take reads a row that already carries it, and keeps
 * what the first attempt stored instead of recording its own version.
 */
export const resolveThreadRecovery = (
  input: Pick<RecordThreadControlEventInput, "contactInbox" | "recoveryReason">,
): ThreadRecovery | null => {
  const { contactInbox, recoveryReason } = input
  if (recoveryReason === undefined) {
    return null
  }
  const stored = contactInbox.threadRecovery
  if (
    contactInbox.threadControlLastEvent === "taken" &&
    stored?.recoveryReason === recoveryReason
  ) {
    return stored
  }
  return buildThreadRecovery(
    recoveryReason,
    readThreadControlColumns(contactInbox).threadControlUpdatedAt,
  )
}

/**
 * Where the owner role of a standby delivery came from: named by the delivery
 * (observed), answered by the channel-side resolver (inferred while the agent
 * answered everyone), or carried over from the stored label (kept as it was,
 * with its original time). An owner delivery stores no role, so no provenance.
 */
export const resolveStandbyProvenance = (input: {
  ownerRole: ThreadControlRole | null | undefined
  resolvedRole: ThreadControlRole | null
  standbyOwnerRole: ThreadControlRole | null
  contactInbox: ContactInboxModel
  now: Date
}): OwnerRoleProvenance | null => {
  if (input.standbyOwnerRole === null) {
    return null
  }
  if (input.ownerRole) {
    return observedOwnerRoleProvenance(input.now)
  }
  if (input.resolvedRole !== null) {
    return inferredOwnerRoleProvenance(input.now)
  }
  return readOwnerRoleProvenance(input.contactInbox)
}
