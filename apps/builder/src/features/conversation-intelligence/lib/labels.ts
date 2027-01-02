import type {
  customerCommitmentState,
  EvaluationCriterion,
  FindingCode,
  IntelligenceDetails,
  IssueCommand,
  IssueResolutionSource,
  intelligenceJobState,
  intelligenceOutcome,
  intelligencePriority,
} from "@chatbotx.io/database/partials"
export const outcomes = {
  RESOLVED: "resolved",
  PARTIALLY_RESOLVED: "partiallyResolved",
  UNRESOLVED: "unresolved",
  WAITING_CUSTOMER: "waitingCustomer",
  WAITING_BUSINESS: "waitingBusiness",
  ABANDONED: "abandoned",
  UNKNOWN: "unknown",
} as const satisfies Record<
  (typeof intelligenceOutcome.options)[number],
  string
>
export const priorities = {
  URGENT: "urgent",
  HIGH: "high",
  MEDIUM: "medium",
  LOW: "low",
  NONE: "none",
} as const satisfies Record<
  (typeof intelligencePriority.options)[number],
  string
>
export const stateKeys = {
  pending: "pending",
  running: "running",
  completed: "completed",
  failed: "failed",
  disabled: "disabled",
  invalidated: "sourceUnavailable",
} as const satisfies Record<
  (typeof intelligenceJobState.options)[number],
  string
>
export const commandKeys = {
  CORRECT: "correctIssue",
  REOPEN: "reopenIssue",
  MERGE: "mergeIssue",
  SPLIT: "splitIssue",
  MOVE: "moveIssue",
  REVIEW: "reviewMatch",
  VERIFY: "verifyCommitments",
  REOPEN_COMMITMENT: "reopenCommitment",
} as const satisfies Record<IssueCommand["command"], string>
export const sentiment = {
  MIXED: "mixed",
  POSITIVE: "positive",
  NEUTRAL: "neutral",
  NEGATIVE: "negative",
  UNKNOWN: "unknown",
} as const satisfies Record<IntelligenceDetails["sentiment"], string>
export const commitmentStates = {
  PENDING: "pendingVerification",
  VERIFIED: "verified",
  CANCELLED: "cancelled",
} as const satisfies Record<
  (typeof customerCommitmentState.options)[number],
  string
>

export const verdicts = {
  PASS: "verdicts.PASS",
  FAIL: "verdicts.FAIL",
  NOT_APPLICABLE: "verdicts.NOT_APPLICABLE",
  INSUFFICIENT_EVIDENCE: "verdicts.INSUFFICIENT_EVIDENCE",
} as const satisfies Record<
  NonNullable<IntelligenceDetails["evaluations"][number]["result"]>,
  string
>
export const criteria = {
  ANSWER: "criteria.ANSWER",
  ACCURACY: "criteria.ACCURACY",
  RESOLUTION: "criteria.RESOLUTION",
  PROFESSIONALISM: "criteria.PROFESSIONALISM",
  EMPATHY: "criteria.EMPATHY",
  CLOSING: "criteria.CLOSING",
  HANDOFF: "criteria.HANDOFF",
  COMMITMENTS: "criteria.COMMITMENTS",
  NO_REPETITION: "criteria.NO_REPETITION",
  TOOL_USE: "criteria.TOOL_USE",
} as const satisfies Record<EvaluationCriterion, string>
export const findingCodes = {
  UNRESOLVED_REQUEST: "findingCodes.UNRESOLVED_REQUEST",
  UNANSWERED_QUESTION: "findingCodes.UNANSWERED_QUESTION",
  PREMATURE_CLOSURE: "findingCodes.PREMATURE_CLOSURE",
  MISSED_COMMITMENT: "findingCodes.MISSED_COMMITMENT",
  HANDOFF_NEEDED: "findingCodes.HANDOFF_NEEDED",
  POSSIBLE_INCORRECT_INFORMATION: "findingCodes.POSSIBLE_INCORRECT_INFORMATION",
  BOT_LOOP: "findingCodes.BOT_LOOP",
  CUSTOMER_COMPLAINT: "findingCodes.CUSTOMER_COMPLAINT",
  SALES_OPPORTUNITY: "findingCodes.SALES_OPPORTUNITY",
  URGENT_RISK: "findingCodes.URGENT_RISK",
  OTHER: "findingCodes.OTHER",
} as const satisfies Record<FindingCode, string>
export const resolutionSources = {
  AI_INFERRED: "resolutionSources.AI_INFERRED",
  CUSTOMER_CONFIRMED: "resolutionSources.CUSTOMER_CONFIRMED",
  HUMAN_CONFIRMED: "resolutionSources.HUMAN_CONFIRMED",
} as const satisfies Record<IssueResolutionSource, string>

type IssueEvent = {
  type: IssueCommand["command"] | "DETECTED"
  sourceId: string | null
  outcomeBefore: string | null
  outcomeAfter: string | null
}
/** Issue history label of an event. */
export function eventKey(event: IssueEvent, issueId: string) {
  switch (event.type) {
    case "DETECTED":
      return event.outcomeBefore === null ? "events.created" : "events.observed"
    case "CORRECT":
      return event.outcomeAfter === "RESOLVED"
        ? "events.resolutionVerified"
        : "events.corrected"
    case "REOPEN":
      return "events.reopened"
    case "MERGE":
      return event.sourceId === issueId ? "events.merged" : "events.mergedIn"
    case "REVIEW":
      return "events.matchCorrected"
    case "MOVE":
      return "events.movedHere"
    case "SPLIT":
      return "splitIssue"
    case "VERIFY":
      return "events.commitmentFulfilled"
    case "REOPEN_COMMITMENT":
      return "events.commitmentReopened"
    default:
      return event.type satisfies never
  }
}
/** A DETECTED event that changed the outcome also shows "Status changed: A → B". */
export function statusChange(event: IssueEvent) {
  const before = outcomes[event.outcomeBefore as keyof typeof outcomes]
  const after = outcomes[event.outcomeAfter as keyof typeof outcomes]
  return event.type === "DETECTED" && before && after && before !== after
    ? { before, after }
    : null
}
