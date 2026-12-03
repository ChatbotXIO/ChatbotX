import type { AiReplyWatchOutcome } from "@chatbotx.io/database/partials"
import { contactInboxAiReplyWatchRepository } from "@chatbotx.io/database/repositories"
import type { ContactInboxModel } from "@chatbotx.io/database/types"
import type { Audience } from "./audience"
import type { EchoKind } from "./echo-attributes"
import type { ReplyMonitoring } from "./reply-monitoring"
import type { TestEligibility } from "./test-eligibility"

/**
 * The "no reply seen" watch of a contact inbox (test-only mode): a customer who
 * is not on the test list wrote, and nobody answered within 5 minutes. A
 * heuristic, never proof. The CAS transitions live in
 * `contactInboxAiReplyWatchRepository`; this file holds the rules around them.
 */

/** How long a watch waits for a reply before the job decides. */
export const REPLY_WATCH_DELAY_MS = 5 * 60 * 1000
/** An `autoTaken` outcome stays visible this long (the retention sweep clears it). */
export const AUTO_TAKEN_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

/** What a standby echo (or our own send) tells about a reply. */
export type ReplyEvidence = {
  echoKind: EchoKind
  /** The provider's timestamp of the reply; `null` when the echo carried none. */
  providerTimestamp: Date | null
}

/**
 * A reply that answers a watch is a Service message, with a provider timestamp.
 * A template (a marketing send is not an answer), or an echo with no timestamp
 * (it cannot be ordered against the watch), never counts. Whether it is AFTER
 * the watch started is decided in the CAS itself.
 */
export const isQualifyingReply = (reply: ReplyEvidence): boolean =>
  reply.echoKind === "service" &&
  reply.providerTimestamp !== null &&
  !Number.isNaN(reply.providerTimestamp.getTime())

/** Outcomes a late reply, a handover to us or a human take may clear. */
const LIVE_OUTCOMES = [
  "pending",
  "flagged",
] as const satisfies readonly AiReplyWatchOutcome[]

const REPLY_WATCH_ARMING_VERDICTS = [
  "arm",
  "alreadyWatching",
  "notTestOnly",
  "monitoringUnavailable",
  "notExcluded",
  "sameBurst",
  "answeredAlready",
  "lostRace",
] as const
export type ReplyWatchArmingVerdict =
  (typeof REPLY_WATCH_ARMING_VERDICTS)[number]

type ArmingFacts = {
  /** The audience the number answers right now. */
  audience: Audience | null
  eligibility: TestEligibility
  monitoring: ReplyMonitoring
  outcome: AiReplyWatchOutcome | null
  since: Date | null
  /** The unanswered inbound (provider time). */
  messageAt: Date
}

type LocalArmingFacts = Pick<ArmingFacts, "outcome" | "since" | "messageAt">

/**
 * The rules the stored row decides alone, ordered: a pending watch ends the
 * question, a message at or before the last answer was answered already (a
 * duplicate delivery), and one inside the last watch's window is the same burst.
 */
const LOCAL_ARMING_RULES: readonly {
  verdict: ReplyWatchArmingVerdict
  holds: (facts: LocalArmingFacts) => boolean
}[] = [
  { verdict: "alreadyWatching", holds: (f) => f.outcome !== "pending" },
  {
    // With no watch, `since` is the time of the last reply that answered the
    // thread: a message at or before it was answered already.
    verdict: "answeredAlready",
    holds: (f) =>
      f.outcome !== null ||
      f.since === null ||
      f.messageAt.getTime() > f.since.getTime(),
  },
  {
    verdict: "sameBurst",
    holds: (f) =>
      f.outcome === null ||
      f.since === null ||
      f.messageAt.getTime() > f.since.getTime() + REPLY_WATCH_DELAY_MS,
  },
]

/** Whether the number answers only the test list: the first remote rule, checkable before any read. */
export const isTestOnlyAudience = (
  audience: string | null,
): audience is "testNumbersOnly" => audience === "testNumbersOnly"

/** Whether reply monitoring is proven: the second remote rule, checkable before the customer is read. */
export const isMonitoringAvailable = (monitoring: ReplyMonitoring): boolean =>
  monitoring === "available"

/** The rules that need what the number or the customer is right now (reads). An `unknown` customer never arms. */
const REMOTE_ARMING_RULES: readonly {
  verdict: ReplyWatchArmingVerdict
  holds: (facts: ArmingFacts) => boolean
}[] = [
  { verdict: "notTestOnly", holds: (f) => isTestOnlyAudience(f.audience) },
  {
    verdict: "monitoringUnavailable",
    holds: (f) => isMonitoringAvailable(f.monitoring),
  },
  { verdict: "notExcluded", holds: (f) => f.eligibility === "excluded" },
]

/** The first local rule that fails, or `null`: decided on the row in hand, with no read. */
export const evaluateLocalArming = (
  facts: LocalArmingFacts,
): ReplyWatchArmingVerdict | null =>
  LOCAL_ARMING_RULES.find((rule) => !rule.holds(facts))?.verdict ?? null

/** The local rules first (cheapest), then the ones that need reads; the first failing one names the verdict. */
export const evaluateReplyWatchArming = (
  facts: ArmingFacts,
): ReplyWatchArmingVerdict =>
  evaluateLocalArming(facts) ??
  REMOTE_ARMING_RULES.find((rule) => !rule.holds(facts))?.verdict ??
  "arm"

type ArmReplyWatchInput = {
  workspaceId: string
  contactInbox: Pick<
    ContactInboxModel,
    | "id"
    | "aiReplyWatchOutcome"
    | "aiReplyWatchSince"
    | "aiReplyWatchGeneration"
  >
  /** The first unanswered inbound: the message a take replays. */
  messageId: string
  messageAt: Date
  audience: Audience | null
  eligibility: TestEligibility
  monitoring: ReplyMonitoring
}

type ArmReplyWatchResult = {
  verdict: ReplyWatchArmingVerdict
  /** The new generation (for the job id `mba-reply-watch-<contactInboxId>-<gen>`); set only when armed. */
  generation: number | null
  /** When armed: the thread's reply watermark the arm overwrote (`null` = none), for the job data. */
  previousReplyAt: Date | null
}

/**
 * Arms a watch when every rule holds: the CAS on the generation read with the
 * row (from no watch, `autoTaken` or `flagged` to `pending`). The caller enqueues
 * the 5 minute job AFTER this returns `arm`, so a lost race enqueues nothing and
 * a later message of the same burst never re-arms.
 */
export const armReplyWatch = async (
  input: ArmReplyWatchInput,
): Promise<ArmReplyWatchResult> => {
  const { contactInbox } = input
  const verdict = evaluateReplyWatchArming({
    audience: input.audience,
    eligibility: input.eligibility,
    monitoring: input.monitoring,
    outcome: contactInbox.aiReplyWatchOutcome ?? null,
    since: contactInbox.aiReplyWatchSince
      ? new Date(contactInbox.aiReplyWatchSince)
      : null,
    messageAt: input.messageAt,
  })
  if (verdict !== "arm") {
    return { verdict, generation: null, previousReplyAt: null }
  }
  const row = await contactInboxAiReplyWatchRepository.arm({
    id: contactInbox.id,
    workspaceId: input.workspaceId,
    expectedGeneration: contactInbox.aiReplyWatchGeneration ?? null,
    since: input.messageAt,
    messageId: input.messageId,
  })
  const previousReplyAt = contactInbox.aiReplyWatchSince
    ? new Date(contactInbox.aiReplyWatchSince)
    : null
  return row
    ? { verdict, generation: row.aiReplyWatchGeneration, previousReplyAt }
    : { verdict: "lostRace", generation: null, previousReplyAt: null }
}

type ClearReplyWatchInput = {
  workspaceId: string
  contactInboxId: string
}

/**
 * A qualifying reply (Meta's agent or a person answered the customer). One
 * atomic repository write whatever the row looks like now: it clears a `pending`
 * or `flagged` watch that started BEFORE the reply, or, with no watch, remembers
 * the reply's time so the message it answered cannot arm one later. A duplicate
 * or older echo changes nothing and `autoTaken` is never touched. A reply that
 * does not qualify (template, no timestamp) never reaches the row.
 */
export const clearWatchOnReply = async (
  input: ClearReplyWatchInput & { reply: ReplyEvidence },
): Promise<void> => {
  const { providerTimestamp } = input.reply
  if (!(isQualifyingReply(input.reply) && providerTimestamp)) {
    return
  }
  await contactInboxAiReplyWatchRepository.recordReply({
    id: input.contactInboxId,
    workspaceId: input.workspaceId,
    repliedAt: providerTimestamp,
  })
}

/**
 * A handover to us (`control_passed`) or a human's take ends the watch,
 * whatever the time: the thread is no longer waiting on anyone else.
 */
export const clearWatchOnOwnershipChange = async (
  input: ClearReplyWatchInput,
): Promise<boolean> =>
  (await contactInboxAiReplyWatchRepository.clear({
    id: input.contactInboxId,
    workspaceId: input.workspaceId,
    fromOutcomes: LIVE_OUTCOMES,
  })) !== null

/** The job found the watch no longer applies (stale generation is handled before this). */
export const clearWatchForGeneration = async (
  input: ClearReplyWatchInput & { generation: number },
): Promise<boolean> =>
  (await contactInboxAiReplyWatchRepository.clear({
    id: input.contactInboxId,
    workspaceId: input.workspaceId,
    fromOutcomes: ["pending"],
    expectedGeneration: input.generation,
  })) !== null

type SettleReplyWatchInput = ClearReplyWatchInput & { generation: number }

/** The take and the replay happened: `pending` becomes `autoTaken` (for the generation the job was queued for). */
export const settleWatchAutoTaken = async (
  input: SettleReplyWatchInput,
): Promise<boolean> =>
  (await contactInboxAiReplyWatchRepository.settle({
    id: input.contactInboxId,
    workspaceId: input.workspaceId,
    expectedGeneration: input.generation,
    outcome: "autoTaken",
  })) !== null

/** A take is not allowed: `pending` becomes `flagged` so a person answers. */
export const settleWatchFlagged = async (
  input: SettleReplyWatchInput,
): Promise<boolean> =>
  (await contactInboxAiReplyWatchRepository.settle({
    id: input.contactInboxId,
    workspaceId: input.workspaceId,
    expectedGeneration: input.generation,
    outcome: "flagged",
  })) !== null

/** Retention: clears one batch of `autoTaken` watches older than 7 days; returns how many. */
export const clearExpiredAutoTakenWatches = (input: {
  now: Date
  limit: number
}): Promise<number> =>
  contactInboxAiReplyWatchRepository.clearExpiredAutoTaken({
    startedBefore: new Date(input.now.getTime() - AUTO_TAKEN_RETENTION_MS),
    limit: input.limit,
  })

type FlagThreadInput = ClearReplyWatchInput & {
  contactInbox: Pick<
    ContactInboxModel,
    "aiReplyWatchOutcome" | "aiReplyWatchGeneration"
  >
  /** The customer's message nobody could take back to answer. */
  messageId: string
  messageAt: Date
}

/**
 * An automatic take-back that evidence allows is blocked by ChatbotX's own
 * routing state (stale snapshot, missing role, suspension): the thread is
 * flagged so a person answers. The same `flagged` outcome the reply watch
 * ends in, so the panel's "No reply seen" counts and lists it. Arms (the same
 * CAS from no watch or `autoTaken`) and settles in the same call; a thread
 * with a `pending` watch is left to its own job, and a `flagged` one is
 * already flagged. Returns whether it flagged.
 */
export const flagThreadForPerson = async (
  input: FlagThreadInput,
): Promise<boolean> => {
  const { contactInbox } = input
  // A `pending` watch is left to its own job; a `flagged` one already says it.
  if (
    contactInbox.aiReplyWatchOutcome === "pending" ||
    contactInbox.aiReplyWatchOutcome === "flagged"
  ) {
    return false
  }
  const armed = await contactInboxAiReplyWatchRepository.arm({
    id: input.contactInboxId,
    workspaceId: input.workspaceId,
    expectedGeneration: contactInbox.aiReplyWatchGeneration ?? null,
    since: input.messageAt,
    messageId: input.messageId,
  })
  if (!armed) {
    return false
  }
  return await settleWatchFlagged({
    workspaceId: input.workspaceId,
    contactInboxId: input.contactInboxId,
    generation: armed.aiReplyWatchGeneration ?? 0,
  })
}

/** A watch armed before `armedBefore` that is still `pending`: its job is due, or lost. */
export type StaleReplyWatch = {
  contactInboxId: string
  inboxId: string
  contactId: string
  generation: number
}

/** The recovery sweep's page of stale `pending` watches (keyset by contact inbox id, partial index). */
export const listStaleReplyWatches = async (input: {
  armedBefore: Date
  afterId?: string
  limit: number
}): Promise<StaleReplyWatch[]> =>
  (await contactInboxAiReplyWatchRepository.listStalePending(input)).map(
    (row) => ({
      contactInboxId: row.id,
      inboxId: row.inboxId,
      contactId: row.contactId,
      generation: row.aiReplyWatchGeneration ?? 0,
    }),
  )
