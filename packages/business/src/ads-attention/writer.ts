import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import {
  ADS_ATTENTION_ACCOUNT_SUBJECT,
  type AdsAttentionKind,
  type AdsAttentionSource,
  type AdsAttentionVerdict,
} from "@chatbotx.io/database/partials"
import {
  type AdsAttentionAccountKey,
  type AdsAttentionBillingSource,
  type AdsAttentionChangeWrite,
  adsAttentionGateRepository,
  adsAttentionRepository,
} from "@chatbotx.io/database/repositories"
import {
  setLocalLockTimeout,
  setLocalStatementTimeout,
  setLocalTransactionTimeout,
} from "@chatbotx.io/database/statement-timeout"
import type { AttentionVerdict } from "./classification"
import { isAdsAttentionEnabled } from "./keys"

/** When and by which writer the verdicts were observed (kept on each transition's outbox row). */
export type AttentionObservation = {
  observedAt: Date
  source: AdsAttentionSource
}

/** One verdict about one subject of an account. */
export type SubjectVerdict = {
  subjectKey: string
  kind: AdsAttentionKind
  verdict: AttentionVerdict
}

type OpenItem = Awaited<
  ReturnType<typeof adsAttentionRepository.listOpenItems>
>[number]

/** Changes per bounded transaction when applying an account's waiting changes. */
export const CHANGE_APPLY_BATCH_SIZE = 200
/** A transaction applying changes stops taking more after this and commits what it applied. */
export const CHANGE_APPLY_TIME_BUDGET_MS = 2000

const buildSubjectKindKey = (subjectKey: string, kind: AdsAttentionKind) =>
  `${subjectKey}|${kind}`

const indexOpenItems = (openItems: readonly OpenItem[]) =>
  new Map(
    openItems.map((item) => [
      buildSubjectKindKey(item.subjectKey, item.kind),
      item,
    ]),
  )

/** True when the verdict changes the item: a new or different failure, or a healthy verdict on an open item. */
const isTransition = (
  verdict: AttentionVerdict,
  openItem: OpenItem | undefined,
): boolean => {
  if (verdict.state === "failing") {
    return openItem === undefined || openItem.reasonCode !== verdict.reasonCode
  }
  return verdict.state === "healthy" && openItem !== undefined
}

/**
 * Applies verdicts to the account's items in the caller's transaction (the
 * caller holds the account's gate): only real changes are written, each with
 * a revision from the account's counter. `openItems` are the open items of
 * the verdicts' subjects, read under the same gate. Returns the writes.
 */
export async function applySubjectVerdicts(
  tx: DatabaseClient,
  key: AdsAttentionAccountKey,
  verdicts: readonly SubjectVerdict[],
  openItems: readonly OpenItem[],
  observation: AttentionObservation,
): Promise<number> {
  const openItemBySubjectKind = indexOpenItems(openItems)
  const transitions = verdicts.filter(({ subjectKey, kind, verdict }) =>
    isTransition(
      verdict,
      openItemBySubjectKind.get(buildSubjectKindKey(subjectKey, kind)),
    ),
  )
  if (transitions.length === 0) {
    return 0
  }
  const firstRevision = await adsAttentionRepository.allocateRevisions(
    key,
    transitions.length,
    tx,
  )
  for (const [index, { subjectKey, kind, verdict }] of transitions.entries()) {
    const write = {
      ...key,
      subjectKey,
      kind,
      revision: firstRevision + index,
      observedAt: observation.observedAt,
      source: observation.source,
    }
    if (verdict.state === "failing") {
      await adsAttentionRepository.observeFailing(
        { ...write, reasonCode: verdict.reasonCode },
        tx,
      )
    } else {
      await adsAttentionRepository.observeHealthy(write, tx)
    }
  }
  return transitions.length
}

/** As `applySubjectVerdicts`, reading the open items of the verdicts' subjects first. */
export async function writeSubjectVerdicts(
  tx: DatabaseClient,
  key: AdsAttentionAccountKey,
  verdicts: readonly SubjectVerdict[],
  observation: AttentionObservation,
): Promise<number> {
  const openItems = await adsAttentionRepository.listOpenItems(
    key,
    verdicts.map((verdict) => verdict.subjectKey),
    tx,
  )
  return await applySubjectVerdicts(tx, key, verdicts, openItems, observation)
}

/**
 * The account's `billingWarning` from its two contributions: failing when
 * either fails, healthy only when both are healthy (adequate healthy
 * coverage), else unknown (the item stays as it is).
 */
export function combineBillingContributions(contributions: {
  discoveryBillingVerdict: AdsAttentionVerdict
  discoveryBillingReasonCode: string | null
  inventoryBillingVerdict: AdsAttentionVerdict
  inventoryBillingReasonCode: string | null
}): AttentionVerdict {
  if (contributions.discoveryBillingVerdict === "failing") {
    return {
      state: "failing",
      reasonCode: contributions.discoveryBillingReasonCode,
    }
  }
  if (contributions.inventoryBillingVerdict === "failing") {
    return {
      state: "failing",
      reasonCode: contributions.inventoryBillingReasonCode,
    }
  }
  return contributions.discoveryBillingVerdict === "healthy" &&
    contributions.inventoryBillingVerdict === "healthy"
    ? { state: "healthy" }
    : { state: "unknown" }
}

/**
 * Stores one writer's billing contribution (never the other's) and applies
 * the combined `billingWarning` verdict, in the caller's gated transaction.
 */
export async function writeBillingContribution(
  tx: DatabaseClient,
  key: AdsAttentionAccountKey,
  source: AdsAttentionBillingSource,
  verdict: AttentionVerdict,
  observedAt: Date,
): Promise<void> {
  const contributions = await adsAttentionRepository.recordBillingContribution(
    {
      ...key,
      source,
      verdict: verdict.state,
      reasonCode: verdict.state === "failing" ? verdict.reasonCode : null,
    },
    tx,
  )
  await writeSubjectVerdicts(
    tx,
    key,
    [
      {
        subjectKey: ADS_ATTENTION_ACCOUNT_SUBJECT,
        kind: "billingWarning",
        verdict: combineBillingContributions(contributions),
      },
    ],
    { observedAt, source },
  )
}

/**
 * Turns an inventory pass's object verdicts into waiting changes, in the
 * pass's own gated transaction: a failure that is new or has a new reason, a
 * healthy verdict for a subject that is open or has a change waiting
 * (unknown verdicts change nothing). Returns the changes written.
 */
export async function recordObjectChanges(
  tx: DatabaseClient,
  key: AdsAttentionAccountKey,
  verdicts: readonly SubjectVerdict[],
  observedAt: Date,
): Promise<number> {
  const decidedVerdicts = verdicts.filter(
    ({ verdict }) => verdict.state !== "unknown",
  )
  if (decidedVerdicts.length === 0) {
    return 0
  }
  const subjectKeys = decidedVerdicts.map((verdict) => verdict.subjectKey)
  const openItemBySubjectKind = indexOpenItems(
    await adsAttentionRepository.listOpenItems(key, subjectKeys, tx),
  )
  const pendingSubjectKinds = new Set(
    (
      await adsAttentionRepository.listPendingChangeSubjects(
        key,
        subjectKeys,
        tx,
      )
    ).map(({ subjectKey, kind }) => buildSubjectKindKey(subjectKey, kind)),
  )
  const changedVerdicts = decidedVerdicts.filter(
    ({ subjectKey, kind, verdict }) => {
      const subjectKindKey = buildSubjectKindKey(subjectKey, kind)
      return (
        pendingSubjectKinds.has(subjectKindKey) ||
        isTransition(verdict, openItemBySubjectKind.get(subjectKindKey))
      )
    },
  )
  if (changedVerdicts.length === 0) {
    return 0
  }
  const firstRevision = await adsAttentionRepository.allocateRevisions(
    key,
    changedVerdicts.length,
    tx,
  )
  const changes: AdsAttentionChangeWrite[] = changedVerdicts.map(
    ({ subjectKey, kind, verdict }, index) => ({
      subjectKey,
      kind,
      verdict: verdict.state === "failing" ? "failing" : "healthy",
      reasonCode: verdict.state === "failing" ? verdict.reasonCode : null,
      revision: firstRevision + index,
      observedAt,
    }),
  )
  await adsAttentionRepository.insertChanges(key, changes, tx)
  return changes.length
}

/** What one bounded application of waiting changes did; `hasMore` = changes remain for the next transaction. */
export type ChangeApplication = { appliedCount: number; hasMore: boolean }

/**
 * Applies up to `CHANGE_APPLY_BATCH_SIZE` of the account's waiting changes,
 * oldest revision first, in one short transaction under the account's gate;
 * each change keeps the revision it was written with. The transaction stops
 * taking changes once `CHANGE_APPLY_TIME_BUDGET_MS` has passed and commits the
 * prefix it applied (always at least one), so its duration is bounded by the
 * budget plus one change, each statement capped by the statement timeout.
 * Null when the gate is busy (a writer is at work on the account: nobody
 * waits, it is retried later). A workspace being purged applies nothing and
 * reports nothing left (its purge removes the changes).
 */
export async function applyPendingChangesBatch(
  key: AdsAttentionAccountKey,
): Promise<ChangeApplication | null> {
  return await db.transaction(async (tx) => {
    await setLocalStatementTimeout(tx, "5s")
    await setLocalLockTimeout(tx, "2s")
    // The hard stop; the elapsed-time budget below is the normal end.
    await setLocalTransactionTimeout(tx, "10s")
    const gateAttempt = await adsAttentionGateRepository.tryLockAccountGate(
      key,
      tx,
    )
    if (gateAttempt === "busy") {
      return null
    }
    if (gateAttempt === "purging") {
      return { appliedCount: 0, hasMore: false }
    }
    const startedAt = Date.now()
    const changes = await adsAttentionRepository.takeChanges(
      key,
      CHANGE_APPLY_BATCH_SIZE,
      tx,
    )
    const appliedChangeIds: string[] = []
    for (const change of changes) {
      if (
        appliedChangeIds.length > 0 &&
        Date.now() - startedAt >= CHANGE_APPLY_TIME_BUDGET_MS
      ) {
        break
      }
      const write = {
        ...key,
        subjectKey: change.subjectKey,
        kind: change.kind,
        revision: change.revision,
        observedAt: change.observedAt,
        source: "inventory" as const,
      }
      if (change.verdict === "failing") {
        await adsAttentionRepository.observeFailing(
          { ...write, reasonCode: change.reasonCode },
          tx,
        )
      } else {
        await adsAttentionRepository.observeHealthy(write, tx)
      }
      appliedChangeIds.push(change.id)
    }
    await adsAttentionRepository.deleteChanges(appliedChangeIds, tx)
    return {
      appliedCount: appliedChangeIds.length,
      hasMore:
        appliedChangeIds.length < changes.length ||
        changes.length === CHANGE_APPLY_BATCH_SIZE,
    }
  })
}

/**
 * Applies the account's waiting changes batch by batch until none is left,
 * the gate is busy or `deadline` passes; true when none is left. What
 * remains is applied by the health scanner (the pass marked the account due).
 * Switched off (`ADS_ATTENTION_ENABLED=false`) nothing is applied: the
 * changes wait, as they are, until it is on again.
 */
export async function drainPendingChanges(
  key: AdsAttentionAccountKey,
  deadline: number,
): Promise<boolean> {
  if (!isAdsAttentionEnabled()) {
    return false
  }
  while (Date.now() < deadline) {
    const application = await applyPendingChangesBatch(key)
    if (application === null) {
      return false
    }
    if (!application.hasMore) {
      return true
    }
  }
  return false
}
