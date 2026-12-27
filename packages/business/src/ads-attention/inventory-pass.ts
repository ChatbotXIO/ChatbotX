import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  type AdsAttentionAccountKey,
  adsAttentionRepository,
  type InventoryEntityRow,
  type InventoryLevelKeys,
} from "@chatbotx.io/database/repositories"
import {
  type AdsAttentionObjectLevel,
  ATTENTION_RULES,
  type AttentionVerdict,
  buildObjectSubjectKey,
  type ObjectAttentionKind,
} from "./classification"
import { isAdsAttentionEnabled } from "./keys"
import {
  recordObjectChanges,
  type SubjectVerdict,
  writeBillingContribution,
} from "./writer"

/** `reasonCode` of an inventory billing failure: one ad or more wait for billing. */
const AD_BILLING_HOLD_REASON_CODE = "adsPendingBilling"

/** A pass with waiting changes is due for the health scanner after this, in case its run dies before applying them. */
export const PENDING_CHANGES_GRACE_MS = 2 * 60_000

const OBJECT_ATTENTION_KINDS: readonly ObjectAttentionKind[] = [
  "rejected",
  "deliveryIssue",
]

/** What an inventory pass read and how it was stored (from `applyInventoryPass`). */
export type InventoryPassAttentionInput = {
  accountKey: AdsAttentionAccountKey
  advertisingAccountId: string
  isComplete: boolean
  rowsByLevel: Record<AdsAttentionObjectLevel, readonly InventoryEntityRow[]>
  storedKeys: InventoryLevelKeys
  unstoredKeys: InventoryLevelKeys
  tombstonedKeys: InventoryLevelKeys
  now: Date
}

const HEALTHY: AttentionVerdict = { state: "healthy" }

/**
 * The object verdicts of one pass: a stored object is judged by the rules; an
 * object the pass tombstoned is confirmed absent (healthy for every object
 * kind). An object the pass read but could not store, or did not see, gives
 * no verdict (unknown).
 */
function judgePassObjects(
  input: InventoryPassAttentionInput,
): SubjectVerdict[] {
  const rules = ATTENTION_RULES[input.accountKey.network]
  const verdicts: SubjectVerdict[] = []
  for (const level of ["campaign", "adSet", "ad"] as const) {
    const storedKeys = new Set(input.storedKeys[level])
    for (const row of input.rowsByLevel[level]) {
      if (!storedKeys.has(row.key)) {
        continue
      }
      const objectVerdicts = rules.judgeObject({ ...row, level })
      for (const kind of OBJECT_ATTENTION_KINDS) {
        const verdict = objectVerdicts[kind]
        if (verdict) {
          verdicts.push({
            subjectKey: buildObjectSubjectKey(level, row.key),
            kind,
            verdict,
          })
        }
      }
    }
    for (const objectKey of input.tombstonedKeys[level]) {
      for (const kind of OBJECT_ATTENTION_KINDS) {
        verdicts.push({
          subjectKey: buildObjectSubjectKey(level, objectKey),
          kind,
          verdict: HEALTHY,
        })
      }
    }
  }
  return verdicts
}

/**
 * The inventory's billing contribution, read from the stored live ads right
 * after the pass was written: failing while one waits for billing (seen now,
 * or missed and not yet confirmed absent: a missing ad keeps its evidence
 * until it is tombstoned or seen clear; a cut pass may open it too); healthy
 * only after a complete pass with every listed ad stored and every live ad of
 * a status known clear; else unknown.
 */
async function judgePassBilling(
  tx: DatabaseClient,
  input: InventoryPassAttentionInput,
): Promise<AttentionVerdict> {
  const coverage = await adsAttentionRepository.findAdBillingCoverage(
    {
      advertisingAccountId: input.advertisingAccountId,
      network: input.accountKey.network,
    },
    tx,
  )
  if (coverage === null) {
    return { state: "unknown" }
  }
  if (coverage.hasHeldAd) {
    return { state: "failing", reasonCode: AD_BILLING_HOLD_REASON_CODE }
  }
  const hasCoverageGap =
    !input.isComplete ||
    input.unstoredKeys.ad.length > 0 ||
    coverage.hasUnknownAd
  return hasCoverageGap ? { state: "unknown" } : HEALTHY
}

/**
 * Called by the inventory run in the transaction that wrote the pass (under
 * the account's gate, fenced by the run's claim): records the pass's object
 * changes (applied later, in bounded transactions) and the inventory's
 * billing contribution. Returns the number of changes waiting.
 */
export async function recordInventoryPassAttention(
  tx: DatabaseClient,
  input: InventoryPassAttentionInput,
): Promise<number> {
  if (
    !(
      isAdsAttentionEnabled() &&
      ATTENTION_RULES[input.accountKey.network].isEnabled
    )
  ) {
    return 0
  }
  const changeCount = await recordObjectChanges(
    tx,
    input.accountKey,
    judgePassObjects(input),
    input.now,
  )
  if (changeCount > 0) {
    await adsAttentionRepository.markHealthCheckDue(
      [input.accountKey],
      new Date(input.now.getTime() + PENDING_CHANGES_GRACE_MS),
      tx,
    )
  }
  await writeBillingContribution(
    tx,
    input.accountKey,
    "inventory",
    await judgePassBilling(tx, input),
    input.now,
  )
  return changeCount
}
