import { ADS_CHANGE_RETENTION_MONTHS } from "@chatbotx.io/database/partials"
import { adsChangeRepository } from "@chatbotx.io/database/repositories/ads-change"
import { adsStagedChangeRepository } from "@chatbotx.io/database/repositories/ads-staged-change"
import { logger } from "../logger"
import { approvalKeyOf } from "./staged-change-actor"
import { settleAfterWrite } from "./staged-change-settle"

/** Staged changes marked per batch. */
export const EXPIRY_BATCH_SIZE = 200
/** One run works for at most this long; the next run continues. */
export const EXPIRY_RUN_BUDGET_MS = 40_000
/** An approval still `approving` after this long lost its process between taking the change and closing it. */
export const STUCK_APPROVAL_MS = 60 * 60_000

/**
 * The staged-change housekeeping job. 1) Marks changes nobody decided in time
 * `expired`, in bounded batches (a change past its time cannot be approved
 * whether or not this has run: the take checks the time itself). 2) Settles
 * approvals left `approving`: if its write's request was answered, the change
 * closes from that answer (the write is never repeated); if no request was ever
 * claimed nothing was sent and it goes back to `pending`; a request still open
 * is left to the change recovery job. 3) Deletes closed changes older than the
 * write history's retention (25 months).
 */
export async function runStagedChangeHousekeeping(
  now: Date = new Date(),
): Promise<{ expired: number; settled: number; deleted: number }> {
  const deadline = Date.now() + EXPIRY_RUN_BUDGET_MS
  let expired = 0
  while (Date.now() < deadline) {
    const count = await adsStagedChangeRepository.expireDue({
      now,
      limit: EXPIRY_BATCH_SIZE,
    })
    expired += count
    if (count < EXPIRY_BATCH_SIZE) {
      break
    }
  }
  const stuck = await adsStagedChangeRepository.listStuckApproving({
    staleBefore: new Date(now.getTime() - STUCK_APPROVAL_MS),
    limit: EXPIRY_BATCH_SIZE,
  })
  let settled = 0
  for (const row of stuck) {
    if (!(row.deciderKind && row.deciderId)) {
      continue
    }
    const decider = { kind: row.deciderKind, id: row.deciderId }
    try {
      const request = await adsChangeRepository.findRequestByKey({
        workspaceId: row.workspaceId,
        actorKind: decider.kind,
        actorId: decider.id,
        procedure: row.procedure,
        idempotencyKey: approvalKeyOf(row),
      })
      if (request && !(request.state === "done" && request.result)) {
        continue
      }
      const closed = await settleAfterWrite({
        row,
        decider,
        // No request: nothing was sent, a refusal the verdict reads as "try again".
        output: request?.result ?? {
          result: { outcome: "rejected", code: "providerUnavailable" },
        },
        resultRequestId: request?.id ?? null,
      })
      settled += closed ? 1 : 0
    } catch (err) {
      logger.error(
        { err, workspaceId: row.workspaceId, id: row.id },
        "Ads staged change: a stuck approval could not be settled",
      )
    }
  }
  // Closed changes are kept as long as the write history (their `resultRequestId` points into it).
  const keepSince = new Date(now)
  keepSince.setUTCMonth(keepSince.getUTCMonth() - ADS_CHANGE_RETENTION_MONTHS)
  let deleted = 0
  while (Date.now() < deadline) {
    const count = await adsStagedChangeRepository.deleteClosedBefore({
      before: keepSince,
      limit: EXPIRY_BATCH_SIZE,
    })
    deleted += count
    if (count < EXPIRY_BATCH_SIZE) {
      break
    }
  }
  return { expired, settled, deleted }
}
