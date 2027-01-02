import type { IssueResolutionSource } from "@chatbotx.io/database/partials"
import type {
  CustomerIssueModel,
  CustomerIssueOccurrenceModel,
} from "@chatbotx.io/database/types"

type OutcomeSource = Pick<
  CustomerIssueOccurrenceModel,
  | "id"
  | "episodeId"
  | "analysisId"
  | "candidateKey"
  | "outcome"
  | "priority"
  | "customerConfirmed"
> & {
  /** Send time (epoch ms) of the newest message the occurrence cites. */
  evidenceAt?: number | null
}
type Outcome = CustomerIssueOccurrenceModel["outcome"]
type Priority = CustomerIssueOccurrenceModel["priority"]

const rank = { NONE: 0, LOW: 1, MEDIUM: 2, HIGH: 3, URGENT: 4 }
const newer = (a: string, b: string) => BigInt(a) > BigInt(b)

/** Several problems of one episode: all resolved, some resolved, or the most pressing wait. */
export function combineOutcomes(outcomes: Outcome[]): Outcome {
  if (outcomes.length && outcomes.every((item) => item === "RESOLVED")) {
    return "RESOLVED"
  }
  if (
    outcomes.includes("RESOLVED") ||
    outcomes.includes("PARTIALLY_RESOLVED")
  ) {
    return "PARTIALLY_RESOLVED"
  }
  if (outcomes.includes("WAITING_BUSINESS")) {
    return "WAITING_BUSINESS"
  }
  if (outcomes.includes("WAITING_CUSTOMER")) {
    return "WAITING_CUSTOMER"
  }
  return outcomes.at(-1) ?? "UNKNOWN"
}

export function maxPriority(priorities: Priority[]): Priority {
  return priorities.reduce<Priority>(
    (current, item) => (rank[item] > rank[current] ? item : current),
    "NONE",
  )
}

/**
 * Occurrences still in force. Within an episode only the newest analysis that
 * saw the issue counts: an occurrence that analysis no longer cites is superseded.
 */
function effectiveOccurrences<T extends OutcomeSource>(occurrences: T[]) {
  const latestAnalysis = new Map<string, string>()
  for (const item of occurrences) {
    const current = latestAnalysis.get(item.episodeId)
    if (!current || newer(item.analysisId, current)) {
      latestAnalysis.set(item.episodeId, item.analysisId)
    }
  }
  const latest = new Map<string, T>()
  for (const item of occurrences) {
    if (item.analysisId !== latestAnalysis.get(item.episodeId)) {
      continue
    }
    const key = `${item.episodeId}\u0000${item.candidateKey}`
    const previous = latest.get(key)
    if (!previous || newer(item.id, previous.id)) {
      latest.set(key, item)
    }
  }
  return [...latest.values()]
}

/**
 * One issue is one business problem, even when merged across episodes: the newest
 * episode decides the outcome; priority is the highest still in force. A
 * resolution is the customer's when an occurrence of that episode says so.
 */
export function aggregateIssueOccurrences(occurrences: OutcomeSource[]) {
  const values = effectiveOccurrences(occurrences)
  const lastEpisode = values.reduce<string | null>(
    (current, item) =>
      !current || newer(item.episodeId, current) ? item.episodeId : current,
    null,
  )
  const decisive = values
    .filter((item) => item.episodeId === lastEpisode)
    .sort((a, b) => (newer(a.id, b.id) ? 1 : -1))
  const outcome = combineOutcomes(decisive.map((item) => item.outcome))
  let resolutionSource: IssueResolutionSource | null = null
  if (outcome === "RESOLVED") {
    resolutionSource = decisive.some((item) => item.customerConfirmed)
      ? "CUSTOMER_CONFIRMED"
      : "AI_INFERRED"
  }
  return {
    outcome,
    priority: maxPriority(values.map((item) => item.priority)),
    state: outcome === "RESOLVED" ? ("CLOSED" as const) : ("OPEN" as const),
    resolutionSource,
  }
}

type ManualOverride = Pick<
  CustomerIssueModel,
  "manualState" | "manualOutcome" | "manualPriority" | "manualOverrideAt"
>
export const clearedManualOverride = {
  manualState: null,
  manualOutcome: null,
  manualPriority: null,
  manualOverrideAt: null,
} satisfies ManualOverride

/**
 * The analysis aggregate with the staff correction stored on the issue on top.
 * A correction holds until an occurrence cites a message sent after it: new
 * customer messages are new evidence, so the analysis decides again and the
 * correction expires.
 */
export function resolveIssueOutcome(
  occurrences: OutcomeSource[],
  issue: ManualOverride,
) {
  const aggregate = aggregateIssueOccurrences(occurrences)
  if (!issue.manualOverrideAt) {
    return { ...aggregate, manualExpired: false }
  }
  const evidenceAt = Math.max(
    0,
    ...effectiveOccurrences(occurrences).map((item) => item.evidenceAt ?? 0),
  )
  if (evidenceAt > issue.manualOverrideAt.getTime()) {
    return { ...aggregate, manualExpired: true }
  }
  const outcome = issue.manualOutcome ?? aggregate.outcome
  let resolutionSource: IssueResolutionSource | null =
    aggregate.resolutionSource
  if (issue.manualOutcome) {
    resolutionSource = outcome === "RESOLVED" ? "HUMAN_CONFIRMED" : null
  }
  return {
    outcome,
    priority: issue.manualPriority ?? aggregate.priority,
    state: issue.manualState ?? aggregate.state,
    resolutionSource,
    manualExpired: false,
  }
}
