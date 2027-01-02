import type { Transaction } from "@chatbotx.io/database/client"
import type { IntelligenceDetails } from "@chatbotx.io/database/partials"
import {
  conversationIntelligenceRepository,
  customerIssueRepository as repository,
} from "@chatbotx.io/database/repositories"
import type {
  ConversationAnalysisModel,
  ConversationEpisodeModel,
} from "@chatbotx.io/database/types"
import { intelligenceException } from "./exception"
import {
  candidateIdentity,
  issueIdentity,
  matchCustomerIssue,
  normalizeIssueKey,
} from "./issue-matching"
import {
  clearedManualOverride,
  combineOutcomes,
  maxPriority,
  resolveIssueOutcome,
} from "./issue-outcome"

const KNOWN_LIMIT = 50

/** Earliest or latest send time of the cited messages, or null without a source. */
function refTime(
  analysis: ConversationAnalysisModel,
  refs: string[],
  mode: "min" | "max",
) {
  const times = refs.flatMap((ref) => {
    const createdAt = analysis.sources[Number(ref.slice(1)) - 1]?.createdAt
    return createdAt ? [new Date(createdAt).getTime()] : []
  })
  if (!times.length) {
    return null
  }
  return new Date(mode === "min" ? Math.min(...times) : Math.max(...times))
}

/** Earlier findings of an episode, so a reanalysis reuses the same keys. */
export async function knownEpisodeFindings(
  workspaceId: string,
  episodeId: string,
  tx: Transaction,
) {
  const [occurrences, commitments] = await Promise.all([
    repository.knownIssues(workspaceId, episodeId, tx),
    repository.commitments(workspaceId, episodeId, tx),
  ])
  const issues = new Map<
    string,
    {
      key: string
      title: string
      intent: string
      businessKey: string | null
      outcome: string
    }
  >()
  for (const row of occurrences) {
    const identity = row.candidateKey
    if (issues.has(identity)) {
      continue
    }
    // ["CANDIDATE", key] keeps the model's key; ["BUSINESS", key] the order ID.
    const parsed: unknown = JSON.parse(identity)
    issues.set(identity, {
      key:
        Array.isArray(parsed) && typeof parsed[1] === "string"
          ? parsed[1]
          : (row.businessKey ?? identity),
      title: row.title,
      intent: row.intent,
      businessKey: row.businessKey,
      outcome: row.outcome,
    })
  }
  return {
    issues: [...issues.values()].slice(0, KNOWN_LIMIT),
    commitments: commitments.slice(0, KNOWN_LIMIT).map((item) => ({
      key: item.candidateKey,
      description: item.description,
      state: item.state,
    })),
  }
}
export type KnownEpisodeFindings = Awaited<
  ReturnType<typeof knownEpisodeFindings>
>

/**
 * Earlier findings of the episode that this analysis withdrew. One is removed
 * only when the model provably saw it again and did not return it: it was in
 * the known list the model received, every message it cites is still inside
 * this analysis's window (a finding whose messages scrolled out is kept), and
 * no person touched it (an occurrence never reviewed on an issue nobody
 * corrected or reopened, a commitment still PENDING). Returns the issues whose
 * outcome must be recomputed.
 */
async function retractWithdrawnFindings(
  episode: ConversationEpisodeModel,
  analysis: ConversationAnalysisModel,
  returned: { issues: ReadonlySet<string>; commitments: ReadonlySet<string> },
  tx: Transaction,
) {
  const workspaceId = episode.workspaceId
  const [known, commitments, occurrences] = await Promise.all([
    repository.knownIssues(workspaceId, episode.id, tx),
    repository.commitments(workspaceId, episode.id, tx),
    repository.episodeOccurrences(workspaceId, episode.id, tx),
  ])
  // The same selection knownEpisodeFindings gave the model.
  const shownIssues = new Set(
    [...new Set(known.map((row) => row.candidateKey))].slice(0, KNOWN_LIMIT),
  )
  const shownCommitments = new Set(
    commitments.slice(0, KNOWN_LIMIT).map((item) => item.candidateKey),
  )
  const issueCandidates = occurrences.filter(
    (row) =>
      row.analysisId !== analysis.id &&
      row.reviewVersion === 1 &&
      shownIssues.has(row.candidateKey) &&
      !returned.issues.has(row.candidateKey),
  )
  const commitmentCandidates = commitments.filter(
    (item): item is typeof item & { analysisId: string } =>
      item.state === "PENDING" &&
      !!item.analysisId &&
      item.analysisId !== analysis.id &&
      shownCommitments.has(item.candidateKey) &&
      !returned.commitments.has(item.candidateKey),
  )
  const earlier = [
    ...new Set(
      [...issueCandidates, ...commitmentCandidates].map(
        (row) => row.analysisId,
      ),
    ),
  ]
  if (!earlier.length) {
    return new Set<string>()
  }
  const sourcesOf = new Map(
    (
      await conversationIntelligenceRepository.analysesById(
        workspaceId,
        earlier,
        tx,
      )
    ).map((row) => [row.id, row.sources]),
  )
  const window = new Set(analysis.sources.map((source) => source.id))
  const seenAgain = (analysisId: string, refs: string[]) => {
    const sources = sourcesOf.get(analysisId)
    return (
      !!sources &&
      refs.length > 0 &&
      refs.every((ref) => {
        const source = sources[refPosition(ref) - 1]
        return !!source && window.has(source.id)
      })
    )
  }
  const unsupported = issueCandidates.filter((row) =>
    seenAgain(row.analysisId, row.refs),
  )
  // A correction or reopen changes only the issue, never its occurrences.
  const handled = await repository.staffHandled(
    workspaceId,
    [...new Set(unsupported.map((row) => row.issueId))],
    tx,
  )
  const withdrawnOccurrences = unsupported.filter(
    (row) => !handled.has(row.issueId),
  )
  const withdrawnCommitments = commitmentCandidates.filter((item) =>
    seenAgain(item.analysisId, item.refs),
  )
  if (withdrawnCommitments.length) {
    await repository.removeWithdrawnCommitments(
      workspaceId,
      withdrawnCommitments.map((item) => item.id),
      tx,
    )
  }
  return withdrawnOccurrences.length
    ? await repository.removeOccurrences(
        workspaceId,
        withdrawnOccurrences.map((row) => row.id),
        tx,
      )
    : new Set<string>()
}

type EpisodeOccurrence = Awaited<
  ReturnType<typeof repository.episodeOccurrences>
>[number]

/**
 * Occurrences recorded before the customer gave the business key (order ID),
 * by the identity the same problem has now. The model reuses the key it was
 * shown, so the earlier occurrence is found by that key and updated, instead
 * of being withdrawn and recorded again as a new issue.
 */
async function earlierOccurrences(
  episode: ConversationEpisodeModel,
  /** Every key the model used for each identity. */
  keysByIdentity: ReadonlyMap<string, string[]>,
  tx: Transaction,
) {
  const found = new Map<string, EpisodeOccurrence>()
  if (!keysByIdentity.size) {
    return found
  }
  const byKey = new Map(
    (
      await repository.episodeOccurrences(episode.workspaceId, episode.id, tx)
    ).map((row) => [row.candidateKey, row]),
  )
  for (const [identity, keys] of keysByIdentity) {
    if (byKey.has(identity)) {
      continue
    }
    for (const key of keys) {
      const row = byKey.get(candidateIdentity(key))
      if (row) {
        found.set(identity, row)
        break
      }
    }
  }
  return found
}

/**
 * Gives the issue of an earlier occurrence the business key it now has. When
 * another issue already holds that key (the same order in an earlier episode),
 * the occurrence and its promises join that issue, unless a person handled
 * this one. Two issues never share a key: a shared key matches neither.
 * Returns the issue the occurrence belongs to.
 */
async function applyBusinessKey(
  episode: ConversationEpisodeModel,
  found: EpisodeOccurrence,
  candidate: IntelligenceDetails["issues"][number] & { businessKey: string },
  tx: Transaction,
) {
  const workspaceId = episode.workspaceId
  const matches = await repository.matching(
    workspaceId,
    episode.contactId,
    episode.inboxId,
    candidate.intent,
    candidate.businessKey,
    tx,
  )
  const holders = matches.holders.filter((row) => row.id !== found.issueId)
  const issue = await repository.get(workspaceId, found.issueId, tx)
  if (!issue) {
    throw intelligenceException("invalidOutput")
  }
  if (!holders.length) {
    if (!issue.businessKey) {
      await repository.update(
        workspaceId,
        issue.id,
        { businessKey: candidate.businessKey },
        tx,
      )
    }
    return issue.id
  }
  const [target] = holders
  const handled =
    found.reviewVersion !== 1 ||
    (await repository.staffHandled(workspaceId, [issue.id], tx)).has(issue.id)
  if (!target || holders.length > 1 || handled) {
    return issue.id
  }
  const promises = (
    await repository.commitments(workspaceId, episode.id, tx)
  ).filter((item) => item.issueId === issue.id)
  const moved = await repository.moveSources(
    workspaceId,
    issue.id,
    target.id,
    [found.id],
    promises.map((item) => item.id),
    tx,
  )
  if (!moved) {
    throw intelligenceException("conflict", 409)
  }
  return target.id
}

/** Called inside the analysis commit transaction; no provider calls or independent commit. */
/** Position of an analysis ref (`m1`, `m2`, …) in the episode. */
const refPosition = (ref: string) => Number(ref.slice(1))
/**
 * Only the customer can confirm a resolution: the claim must cite a customer
 * message sent after a cited bot or agent reply. Citing only the original
 * request (or only a business message) is not a confirmation.
 */
export function confirmedByCustomer(
  issue: { customerConfirmed: boolean; refs: string[] },
  customerRefs: ReadonlySet<string>,
) {
  if (!issue.customerConfirmed) {
    return false
  }
  const replies = issue.refs
    .filter((ref) => !customerRefs.has(ref))
    .map(refPosition)
  if (replies.length === 0) {
    return false
  }
  const firstReply = Math.min(...replies)
  return issue.refs.some(
    (ref) => customerRefs.has(ref) && refPosition(ref) > firstReply,
  )
}

export async function ingestIntelligenceIssues(
  episode: ConversationEpisodeModel,
  analysis: ConversationAnalysisModel,
  details: IntelligenceDetails,
  tx: Transaction,
  /** References ("m<n>") of the analysed messages the customer sent. */
  customerRefs: ReadonlySet<string> = new Set(),
) {
  const workspaceId = episode.workspaceId
  const candidates = new Map<
    string,
    IntelligenceDetails["commitments"][number]
  >()
  for (const item of details.commitments) {
    const key = normalizeIssueKey(item.key)
    const normalized = {
      ...item,
      key,
      issueKey: item.issueKey ? normalizeIssueKey(item.issueKey) : null,
    }
    const previous = candidates.get(key)
    if (
      !key ||
      (previous && JSON.stringify(previous) !== JSON.stringify(normalized))
    ) {
      throw intelligenceException("invalidOutput")
    }
    candidates.set(key, normalized)
  }
  // A model may repeat the same normalized issue key in one response.
  const issues = new Map<string, IntelligenceDetails["issues"][number]>()
  const identityKeys = new Map<string, string>()
  const businessKeys = new Map<string, string[]>()
  for (const issue of details.issues) {
    const key = normalizeIssueKey(issue.key)
    const intent = normalizeIssueKey(issue.intent)
    const businessKey = issue.businessKey
      ? normalizeIssueKey(issue.businessKey)
      : null
    const identity = issueIdentity(issue)
    const normalized = {
      ...issue,
      key,
      intent,
      businessKey,
      // Checked per candidate, before candidates with one business key merge.
      customerConfirmed: confirmedByCustomer(issue, customerRefs),
    }
    const previous = issues.get(identity)
    if (
      !(key && intent) ||
      (identityKeys.has(key) && identityKeys.get(key) !== identity)
    ) {
      throw intelligenceException("invalidOutput")
    }
    identityKeys.set(key, identity)
    if (businessKey) {
      businessKeys.set(identity, [...(businessKeys.get(identity) ?? []), key])
    }
    if (
      previous &&
      JSON.stringify({ ...previous, key }) !== JSON.stringify(normalized)
    ) {
      if (!businessKey) {
        throw intelligenceException("invalidOutput")
      }
      // One order under two labels is one problem: keep the first label.
      issues.set(identity, {
        ...previous,
        outcome: combineOutcomes([previous.outcome, normalized.outcome]),
        priority: maxPriority([previous.priority, normalized.priority]),
        customerConfirmed:
          previous.customerConfirmed || normalized.customerConfirmed,
        refs: [...new Set([...previous.refs, ...normalized.refs])],
      })
      continue
    }
    issues.set(identity, normalized)
  }
  const earlier = await earlierOccurrences(episode, businessKeys, tx)
  const retracted = await retractWithdrawnFindings(
    episode,
    analysis,
    {
      issues: new Set([
        ...issues.keys(),
        ...[...earlier.values()].map((row) => row.candidateKey),
      ]),
      commitments: new Set(candidates.keys()),
    },
    tx,
  )
  const issueIds = new Map<string, string>()
  const touched = new Map<string, number>()
  const created = new Set<string>()
  // Messages this analysis cites per issue: their time dates a resolution.
  const cited = new Map<string, string[]>()
  const cite = (issueId: string, refs: string[]) =>
    cited.set(issueId, [...(cited.get(issueId) ?? []), ...refs])
  for (const [candidateKey, candidate] of issues) {
    const customerConfirmed = candidate.customerConfirmed
    const unkeyed = earlier.get(candidateKey)
    const existing =
      unkeyed ??
      (await repository.episodeOccurrence(
        workspaceId,
        episode.id,
        candidateKey,
        tx,
      ))
    if (existing) {
      if (existing.analysisId === analysis.id) {
        issueIds.set(candidateKey, existing.issueId)
        continue
      }
      let issueId = existing.issueId
      if (unkeyed && candidate.businessKey) {
        issueId = await applyBusinessKey(
          episode,
          unkeyed,
          { ...candidate, businessKey: candidate.businessKey },
          tx,
        )
      }
      const joined = issueId !== existing.issueId
      if (joined) {
        // Recomputed from what it has left, and dropped when that is nothing.
        retracted.add(existing.issueId)
      }
      await repository.updateOccurrence(
        workspaceId,
        existing.id,
        {
          analysisId: analysis.id,
          candidateKey,
          refs: candidate.refs,
          outcome: candidate.outcome,
          priority: candidate.priority,
          customerConfirmed,
          // The analysis moved it, not a person: a later one may withdraw it.
          ...(joined ? { reviewVersion: 1 } : {}),
        },
        tx,
      )
      const issue = await repository.get(workspaceId, issueId, tx)
      if (!issue) {
        throw intelligenceException("invalidOutput")
      }
      touched.set(issue.id, (touched.get(issue.id) ?? issue.version) + 1)
      issueIds.set(candidateKey, issueId)
      cite(issue.id, candidate.refs)
      continue
    }
    const intent = normalizeIssueKey(candidate.intent)
    const matches = await repository.matching(
      workspaceId,
      episode.contactId,
      episode.inboxId,
      intent,
      candidate.businessKey,
      tx,
    )
    const matching = matchCustomerIssue(candidate, matches)
    const issue =
      matching.match ??
      (await repository.insert(
        {
          workspaceId,
          contactId: episode.contactId,
          inboxId: episode.inboxId,
          title: candidate.title,
          intent,
          businessKey: candidate.businessKey
            ? normalizeIssueKey(candidate.businessKey)
            : null,
          state: candidate.outcome === "RESOLVED" ? "CLOSED" : "OPEN",
          outcome: candidate.outcome,
          priority: candidate.priority,
          version: 1,
          firstReportedAt:
            refTime(analysis, candidate.refs, "min") ?? episode.startedAt,
          firstResolvedAt: null,
        },
        tx,
      ))
    const version = touched.get(issue.id) ?? issue.version
    touched.set(issue.id, matching.match ? version + 1 : version)
    if (!matching.match) {
      created.add(issue.id)
    }
    issueIds.set(candidateKey, issue.id)
    cite(issue.id, candidate.refs)
    await repository.insertOccurrence(
      {
        workspaceId,
        issueId: issue.id,
        episodeId: episode.id,
        analysisId: analysis.id,
        candidateKey,
        refs: candidate.refs,
        outcome: candidate.outcome,
        priority: candidate.priority,
        customerConfirmed,
        proposedIssueId: matching.proposal?.id ?? null,
        reviewVersion: 1,
      },
      tx,
    )
  }
  for (const [id, version] of touched) {
    const issue = await repository.get(workspaceId, id, tx)
    const occurrences = await repository.outcomeSources(workspaceId, id, tx)
    if (occurrences.length > 500) {
      throw intelligenceException("tooManyOccurrences")
    }
    if (!issue) {
      throw new Error("Issue missing during analysis transaction")
    }
    // A staff correction survives a reanalysis unless newer messages are cited.
    const { manualExpired, ...aggregate } = resolveIssueOutcome(
      occurrences,
      issue,
    )
    await repository.update(
      workspaceId,
      id,
      {
        ...aggregate,
        ...(manualExpired ? clearedManualOverride : {}),
        version,
        // Resolution time is when the resolving messages were sent, not analysis time.
        firstResolvedAt:
          issue.firstResolvedAt ??
          (aggregate.outcome === "RESOLVED"
            ? (refTime(analysis, cited.get(id) ?? [], "max") ??
              analysis.analyzedAt)
            : null),
      },
      tx,
    )
    await repository.event(
      {
        workspaceId,
        issueId: id,
        type: "DETECTED",
        operationId: `analysis:${analysis.id}:${id}`,
        actor: "analysis",
        reason: "Source-supported issue updated",
        payload: {
          episodeId: episode.id,
          analysisId: analysis.id,
          state: aggregate.state,
          priority: aggregate.priority,
          // A new issue has no earlier outcome, so its first one is a change.
          outcomeBefore: created.has(id) ? null : issue.outcome,
          outcomeAfter: aggregate.outcome,
          resolutionSource: aggregate.resolutionSource,
        },
      },
      tx,
    )
  }
  // An issue that lost a withdrawn occurrence and got no new one is recomputed
  // from what remains, as retention does after deleting an analysis.
  for (const id of retracted) {
    if (!touched.has(id)) {
      await restoreRetainedIssue(workspaceId, id, tx)
    }
  }
  const commitments = await repository.commitments(workspaceId, episode.id, tx)
  if (commitments.length > 500) {
    throw intelligenceException("tooManyOccurrences")
  }
  const byKey = new Map(commitments.map((item) => [item.candidateKey, item]))
  const additions = [...candidates.keys()].filter((key) => !byKey.has(key))
  if (commitments.length + additions.length > 500) {
    throw intelligenceException("tooManyOccurrences")
  }
  for (const [candidateKey, candidate] of candidates) {
    const existing = byKey.get(candidateKey)
    if (existing) {
      if (existing.state === "PENDING" && existing.analysisId !== analysis.id) {
        await repository.updateCommitment(
          workspaceId,
          existing.id,
          {
            analysisId: analysis.id,
            description: candidate.description,
            responsibleParty:
              candidate.responsibleParty?.trim() || existing.responsibleParty,
            dueAt: candidate.dueAt ? new Date(candidate.dueAt) : existing.dueAt,
            refs: candidate.refs,
            version: existing.version + 1,
          },
          tx,
        )
      }
      continue
    }
    await repository.insertCommitment(
      {
        workspaceId,
        episodeId: episode.id,
        analysisId: analysis.id,
        issueId: candidate.issueKey
          ? (issueIds.get(identityKeys.get(candidate.issueKey) ?? "") ?? null)
          : null,
        candidateKey,
        description: candidate.description,
        responsibleParty: candidate.responsibleParty,
        dueAt: candidate.dueAt ? new Date(candidate.dueAt) : null,
        refs: candidate.refs,
        state: "PENDING",
        version: 1,
      },
      tx,
    )
  }
  if (retracted.size) {
    // Drops an issue left with no source that no person acted on.
    await repository.pruneOrphans(workspaceId, tx)
  }
}

// Called after the analysis FK cascades and before releasing the workspace lock.
export async function restoreRetainedIssue(
  workspaceId: string,
  issueId: string,
  tx: Transaction,
) {
  const issue = await repository.get(workspaceId, issueId, tx)
  if (!issue || issue.canonicalId) {
    return
  }
  const occurrences = await repository.outcomeSources(workspaceId, issueId, tx)
  if (occurrences.length > 500) {
    throw intelligenceException("tooManyOccurrences")
  }
  const firstResolvedAt = await repository.firstResolution(
    workspaceId,
    issueId,
    tx,
  )
  const { manualExpired, ...aggregate } = resolveIssueOutcome(
    occurrences,
    issue,
  )
  await repository.update(
    workspaceId,
    issueId,
    {
      ...aggregate,
      ...(manualExpired ? clearedManualOverride : {}),
      firstResolvedAt,
      version: issue.version + 1,
    },
    tx,
  )
}
