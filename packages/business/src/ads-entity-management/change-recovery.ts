import {
  type AdsChangeState,
  SEND_ATTEMPTED_CODE,
} from "@chatbotx.io/database/partials"
import {
  type AdsChangeRowInput,
  adsChangeRepository,
} from "@chatbotx.io/database/repositories/ads-change"
import type {
  AdsChangeModel,
  AdsChangeRequestModel,
} from "@chatbotx.io/database/types"
import { adsAdapterOf } from "../ads-analytics/network-adapter"
import { logger } from "../logger"
import {
  RECOVERED_CODE,
  STATUS_FIELD,
  STATUS_PROCEDURE,
  type StatusRequestPayload,
  statusOutputOf,
} from "./change-rows"
import {
  type ObservedObject,
  recordStatusInInventory,
} from "./inventory-record"
import { updateEntityStatusInputSchema } from "./schema"

/** A request nobody answered for this long is taken by the recovery job (a live call answers within its own timeouts, a few minutes at most). */
export const RECOVERY_STALE_AFTER_MS = 10 * 60_000
/** Requests one run takes. */
export const RECOVERY_BATCH_SIZE = 20
/** After this many takes the objects the network could not be read for stay `unknown` for good. */
export const RECOVERY_MAX_ATTEMPTS = 5

const payloadOf = (
  request: AdsChangeRequestModel,
): StatusRequestPayload | null => {
  const parsed = updateEntityStatusInputSchema.safeParse(request.payload)
  return parsed.success ? parsed.data : null
}

/** A change row's intent: the object may or may not have been changed. */
const isPending = (change: AdsChangeModel): boolean =>
  change.state === "unknown" && change.code === SEND_ATTEMPTED_CODE

const unknownRow = (
  change: AdsChangeModel,
  code: string,
  observed: string | null = null,
): AdsChangeRowInput => ({
  rowIndex: change.rowIndex,
  network: change.network,
  adAccountKey: change.adAccountKey,
  level: change.level,
  objectKey: change.objectKey,
  field: STATUS_FIELD,
  expected: change.expected,
  target: change.target,
  observed,
  state: "unknown" satisfies AdsChangeState,
  code,
})

/**
 * Reads back the objects of a request whose answer was lost, and closes it.
 * It NEVER sends: the pending rows (the intent stored before each send) are
 * read through the network's own reader, and a row only moves forward:
 * - the object reads the target: `applied` (code `recovered`: we cannot say
 *   our send did it, so the answer says `unverified`, not `updated`);
 * - it reads another value, is not listed, or belongs to another account than
 *   the one pinned in the intent: `unknown`. An old value is never a failure:
 *   the write may land later;
 * - the read failed: tried again on a later run until `RECOVERY_MAX_ATTEMPTS`,
 *   then `unknown`.
 * An id with no row was never sent. The request is then answered from its rows.
 */
async function recoverStatusRequest(
  request: AdsChangeRequestModel,
): Promise<"closed" | "retry"> {
  const { workspaceId } = request
  const payload = payloadOf(request)
  if (!payload) {
    logger.error(
      { requestId: request.id },
      "Ads write recovery: unreadable payload; closed from its rows",
    )
  }
  const changes = await adsChangeRepository.listChangesOfRequest({
    workspaceId,
    requestId: request.id,
  })
  const pending = changes.filter(isPending)
  let retry = false
  if (payload && pending.length > 0) {
    const reader = adsAdapterOf(payload.network)?.readEntityStatuses
    const readAt = new Date()
    const answers = reader
      ? await reader({
          workspaceId,
          level: payload.level,
          ids: pending.map((change) => change.objectKey),
          status: payload.status,
        }).catch((err: unknown) => {
          logger.warn(
            { err, requestId: request.id },
            "Ads write recovery: read failed",
          )
          return []
        })
      : []
    const answerOf = new Map(answers.map((answer) => [answer.id, answer]))
    const exhausted = request.attempts >= RECOVERY_MAX_ATTEMPTS
    const rows: AdsChangeRowInput[] = []
    const observedObjects: ObservedObject[] = []
    for (const change of pending) {
      const answer = answerOf.get(change.objectKey)
      if (!answer || answer.state === "failed") {
        if (exhausted) {
          rows.push(unknownRow(change, "readBackFailed"))
        } else {
          retry = true
        }
      } else if (answer.state === "missing") {
        rows.push(unknownRow(change, "writeUnconfirmed"))
      } else if (answer.adAccountId === change.adAccountKey) {
        rows.push({
          ...unknownRow(change, RECOVERED_CODE, answer.configuredStatus),
          state: answer.atTarget ? "applied" : "unknown",
          code: answer.atTarget ? RECOVERED_CODE : "writeUnconfirmed",
        })
        if (answer.configuredStatus !== null) {
          observedObjects.push({
            adAccountKey: answer.adAccountId,
            objectKey: change.objectKey,
            configuredStatus: answer.configuredStatus,
            effectiveStatus: null,
            observedAt: readAt,
          })
        }
      } else {
        rows.push(unknownRow(change, "writeUnconfirmed"))
      }
    }
    await adsChangeRepository.settleChanges({
      workspaceId,
      requestId: request.id,
      rows,
    })
    await recordStatusInInventory({
      workspaceId,
      network: payload.network,
      level: payload.level,
      objects: observedObjects,
    })
  }
  if (retry) {
    await adsChangeRepository.releaseForRetry({
      workspaceId,
      id: request.id,
    })
    return "retry"
  }
  await adsChangeRepository.finishRequestFromRows({
    workspaceId,
    id: request.id,
    build: (rows) =>
      payload ? statusOutputOf(payload, rows) : { results: [] },
  })
  return "closed"
}

/**
 * The recovery job's run: takes requests whose answer is overdue and closes
 * them from reads (never a send). One request failing does not stop the
 * others; it is taken again after the stale window, up to the attempt limit.
 */
export async function recoverAdsChangeRequests(
  now: Date = new Date(),
): Promise<{ taken: number; closed: number }> {
  const taken = await adsChangeRepository.takeForRecovery({
    staleBefore: new Date(now.getTime() - RECOVERY_STALE_AFTER_MS),
    limit: RECOVERY_BATCH_SIZE,
  })
  let closed = 0
  for (const request of taken) {
    try {
      if (request.procedure !== STATUS_PROCEDURE) {
        logger.error(
          { requestId: request.id, procedure: request.procedure },
          "Ads write recovery: a procedure without a recovery",
        )
        continue
      }
      if ((await recoverStatusRequest(request)) === "closed") {
        closed += 1
      }
    } catch (err) {
      logger.error(
        { err, requestId: request.id },
        "Ads write recovery failed for a request",
      )
    }
  }
  return { taken: taken.length, closed }
}
