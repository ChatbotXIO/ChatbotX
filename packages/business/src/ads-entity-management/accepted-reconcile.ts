import { adsChangeRepository } from "@chatbotx.io/database/repositories/ads-change"
import {
  type AdsAcceptedSettlement,
  type AdsNetwork,
  adsAdapterOf,
} from "../ads-analytics/network-adapter"
import { logger } from "../logger"
import { refreshAccountAfterWrite } from "./refresh-after-write"

/** `applied` by the reconciliation: a read or a task poll showed it (not by the live call). */
export const RECONCILED_CODE = "reconciled"

/** An accepted change nothing could prove after this long past its time stays `unknown`, whatever the reads say (access revoked, reads failing, no adapter). */
export const ACCEPTED_HARD_DEADLINE_MS = 48 * 60 * 60_000

/** One change is looked at once per this long (a copy task poll counts toward the network's rate limits). */
export const ACCEPTED_POLL_INTERVAL_MS = 60_000
/** Changes one run looks at; the rest wait for the next minute. */
export const ACCEPTED_BATCH_SIZE = 20

/**
 * Looks again at the changes a network accepted and applies later (a scheduled
 * TikTok budget, a copy task) and moves each to its final state: `applied`
 * (the read or the task shows it), `rejected` (the task failed for good) or
 * `unknown` (no proof after the network's own window; never retried, never
 * called failed). It only reads and polls: it NEVER sends a change. One change
 * failing does not stop the others.
 */
export async function reconcileAcceptedChanges(
  now: Date = new Date(),
): Promise<{ taken: number; settled: number }> {
  const taken = await adsChangeRepository.takeAcceptedDue({
    now,
    minPollMs: ACCEPTED_POLL_INTERVAL_MS,
    limit: ACCEPTED_BATCH_SIZE,
  })
  let settled = 0
  for (const change of taken) {
    try {
      const network = change.network as AdsNetwork
      const deadline =
        (change.effectiveAt ?? change.createdAt).getTime() +
        ACCEPTED_HARD_DEADLINE_MS
      const reconcile = adsAdapterOf(network)?.reconcileAccepted
      const answer: AdsAcceptedSettlement =
        now.getTime() > deadline || !reconcile
          ? { kind: "unknown", code: "writeUnconfirmed" }
          : await reconcile(change).catch((err: unknown) => {
              logger.warn(
                { err, changeId: change.id },
                "Ads accepted change: look failed; tried again next run",
              )
              return { kind: "pending" } as const
            })
      if (answer.kind === "pending") {
        continue
      }
      const isMoved = await adsChangeRepository.settleAcceptedChange({
        workspaceId: change.workspaceId,
        id: change.id,
        state: answer.kind,
        code: answer.kind === "applied" ? RECONCILED_CODE : answer.code,
        observed: answer.kind === "rejected" ? null : (answer.observed ?? null),
        claimedAt: change.updatedAt,
      })
      if (isMoved) {
        settled += 1
        if (answer.kind === "applied" && change.adAccountKey !== null) {
          await refreshAccountAfterWrite({
            workspaceId: change.workspaceId,
            network,
            adAccountKey: change.adAccountKey,
          })
        }
      }
    } catch (err) {
      logger.error(
        { err, changeId: change.id },
        "Ads accepted change: reconciliation failed for a change",
      )
    }
  }
  return { taken: taken.length, settled }
}
