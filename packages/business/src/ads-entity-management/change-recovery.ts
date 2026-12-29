import {
  type AdsChangeState,
  contactActivityAdProviders,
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
import { z } from "zod"
import { adsLevels } from "../ads-analytics/ad-performance-report-schema"
import { adsAdapterOf } from "../ads-analytics/network-adapter"
import { logger } from "../logger"
import {
  RECOVERED_CODE,
  STATUS_FIELD,
  STATUS_PROCEDURE,
  type StatusRequestPayload,
  statusOutputOf,
} from "./change-rows"
import { BULK_UPDATE_PROCEDURE } from "./entity-bulk-schema"
import { valueOfLive } from "./entity-change-decision"
import {
  type BulkChangePayload,
  bulkOutputOf,
  type EntityChangePayload,
  entityChangeOutputOf,
  UPDATE_ENTITY_PROCEDURE,
} from "./entity-change-rows"
import { entityChangeSchema } from "./entity-change-schema"
import {
  DELETED_VALUE,
  deleteOutputOf,
  duplicateOutputOf,
  isDeletedLive,
  PRESENT_VALUE,
} from "./entity-structure-rows"
import {
  DELETE_ENTITY_PROCEDURE,
  DUPLICATE_ENTITY_PROCEDURE,
} from "./entity-structure-schema"
import {
  type ObservedObject,
  recordFieldsInInventory,
  recordStatusInInventory,
} from "./inventory-record"
import { refreshAccountAfterWrite } from "./refresh-after-write"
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

/** A pending entity row moved to a final `unknown`/`applied` state (the caller sets the state). */
const entityUnknownRow = (
  change: AdsChangeModel,
  code: string,
  observed: string | null = null,
): AdsChangeRowInput => ({
  rowIndex: change.rowIndex,
  network: change.network,
  adAccountKey: change.adAccountKey,
  level: change.level,
  objectKey: change.objectKey,
  field: change.field,
  expected: change.expected,
  target: change.target,
  observed,
  state: "unknown" satisfies AdsChangeState,
  code,
  // The ids of the network's own call outlive a lost answer (a copy's request id).
  vendorTaskId: change.vendorTaskId,
  vendorRequestId: change.vendorRequestId,
})

const unreadableResult = {
  id: "",
  field: "name" as const,
  period: null,
  adAccountId: null,
  before: null,
  after: null,
  outcome: "rejected" as const,
  code: "providerUnavailable" as const,
}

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

const entityPayloadSchema = z.object({
  network: contactActivityAdProviders,
  level: adsLevels,
  id: z.string(),
  change: entityChangeSchema,
})

/**
 * Reads one pending entity row back and moves it forward (never sends): the
 * field reads the target at the pinned account -> `applied` (`recovered`);
 * another value, a missing object or another account -> `unknown`; a failed
 * read is `retry` until the attempt limit, then `unknown`.
 */
async function recoverEntityRow(input: {
  request: AdsChangeRequestModel
  payload: EntityChangePayload
  pending: AdsChangeModel
}): Promise<"settled" | "retry"> {
  const { request, payload, pending } = input
  const { workspaceId } = request
  const reader = adsAdapterOf(payload.network)?.readEntityLive
  const read = reader
    ? await reader({
        workspaceId,
        level: payload.level,
        id: payload.id,
      }).catch((err: unknown) => {
        logger.warn(
          { err, requestId: request.id },
          "Ads write recovery: read failed",
        )
        return null
      })
    : null
  const exhausted = request.attempts >= RECOVERY_MAX_ATTEMPTS
  const settle = (row: AdsChangeRowInput) =>
    adsChangeRepository.settleChanges({
      workspaceId,
      requestId: request.id,
      rows: [row],
    })
  const field = pending.field as Parameters<typeof valueOfLive>[1]
  if (!read || (read.state === "refused" && read.code !== "notFound")) {
    if (!exhausted) {
      return "retry"
    }
    await settle(entityUnknownRow(pending, "readBackFailed"))
  } else if (read.state === "refused") {
    await settle(entityUnknownRow(pending, "writeUnconfirmed"))
  } else if (read.live.adAccountId === pending.adAccountKey) {
    const observed = valueOfLive(read.live, field)
    const atTarget = observed !== null && observed === pending.target
    await settle({
      ...entityUnknownRow(
        pending,
        atTarget ? RECOVERED_CODE : "writeUnconfirmed",
        observed,
      ),
      state: atTarget ? "applied" : "unknown",
    })
    await recordFieldsInInventory({
      workspaceId,
      network: payload.network,
      level: payload.level,
      objects: [
        {
          adAccountKey: read.live.adAccountId,
          objectKey: payload.id,
          observedAt: read.live.observedAt,
          fields: read.live.inventory,
        },
      ],
    })
  } else {
    await settle(entityUnknownRow(pending, "writeUnconfirmed"))
  }
  return "settled"
}

/**
 * Reads back the object of an entity change whose answer was lost, and closes
 * it. Like the status recovery it NEVER sends: the pending intent row is read
 * through the network's live reader, and the row only moves forward:
 * the field reads the target at the pinned account -> `applied` (`recovered`:
 * we cannot say our send did it, so the answer says `unverified`); another
 * value, a missing object or another account -> `unknown`; a failed read is
 * tried again on a later run until the attempt limit.
 */
async function recoverEntityChangeRequest(
  request: AdsChangeRequestModel,
): Promise<"closed" | "retry"> {
  const { workspaceId } = request
  const parsed = entityPayloadSchema.safeParse(request.payload)
  const payload: EntityChangePayload | null = parsed.success
    ? parsed.data
    : null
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
  const pending = changes.find(isPending)
  const retry =
    payload && pending
      ? (await recoverEntityRow({ request, payload, pending })) === "retry"
      : false
  if (retry) {
    await adsChangeRepository.releaseForRetry({ workspaceId, id: request.id })
    return "retry"
  }
  await adsChangeRepository.finishRequestFromRows({
    workspaceId,
    id: request.id,
    build: (rows) =>
      payload
        ? entityChangeOutputOf(payload, rows)
        : { result: unreadableResult },
  })
  return "closed"
}

const bulkPayloadSchema = z.object({
  network: contactActivityAdProviders,
  level: adsLevels,
  rows: z.array(z.object({ id: z.string(), change: entityChangeSchema })),
})

/**
 * Reads back every pending row of a bulk request whose answer was lost, and
 * closes it. Like the single recovery it NEVER sends: each pending intent row
 * (one per object whose send may have happened) is read through the network's
 * live reader and only moves forward; a row with no intent row was never sent
 * and is answered as such. One unreadable object keeps the request open for a
 * later run (until the attempt limit) without holding back the others.
 */
async function recoverBulkRequest(
  request: AdsChangeRequestModel,
): Promise<"closed" | "retry"> {
  const { workspaceId } = request
  const parsed = bulkPayloadSchema.safeParse(request.payload)
  const payload: BulkChangePayload | null = parsed.success ? parsed.data : null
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
  let retry = false
  if (payload) {
    for (const pending of changes.filter(isPending)) {
      const row = payload.rows[pending.rowIndex]
      if (!row) {
        continue
      }
      const outcome = await recoverEntityRow({
        request,
        payload: { network: payload.network, level: payload.level, ...row },
        pending,
      })
      retry = retry || outcome === "retry"
    }
  }
  if (retry) {
    await adsChangeRepository.releaseForRetry({ workspaceId, id: request.id })
    return "retry"
  }
  await adsChangeRepository.finishRequestFromRows({
    workspaceId,
    id: request.id,
    build: (rows) =>
      bulkOutputOf(
        payload ?? { network: "meta", level: "campaign", rows: [] },
        rows,
      ),
  })
  return "closed"
}

const structurePayloadSchema = z.object({
  network: contactActivityAdProviders,
  level: adsLevels,
  id: z.string(),
  deepCopy: z.boolean().optional(),
})

/**
 * Reads back the object of a delete whose answer was lost, and closes it. It
 * NEVER sends: the object gone from the network's complete list is `applied`
 * (`recovered`: we cannot say our send did it, so the answer says
 * `unverified`); still there, or another account, is `unknown`; a failed read
 * is tried again on a later run until the attempt limit.
 */
async function recoverDeleteRequest(
  request: AdsChangeRequestModel,
): Promise<"closed" | "retry"> {
  const { workspaceId } = request
  const parsed = structurePayloadSchema.safeParse(request.payload)
  const payload = parsed.success ? parsed.data : null
  const changes = await adsChangeRepository.listChangesOfRequest({
    workspaceId,
    requestId: request.id,
  })
  const pending = changes.find(isPending)
  let retry = false
  if (payload && pending) {
    const reader = adsAdapterOf(payload.network)?.readEntityLive
    const read = reader
      ? await reader({
          workspaceId,
          level: payload.level,
          id: payload.id,
          // Gone only means gone from the account the delete was sent to.
          adAccountId: pending.adAccountKey ?? undefined,
        }).catch((err: unknown) => {
          logger.warn(
            { err, requestId: request.id },
            "Ads delete recovery: read failed",
          )
          return null
        })
      : null
    const settle = (row: AdsChangeRowInput) =>
      adsChangeRepository.settleChanges({
        workspaceId,
        requestId: request.id,
        rows: [row],
      })
    const isGone =
      (read?.state === "refused" && read.code === "notFound") ||
      (read?.state === "ok" && isDeletedLive(read.live))
    if (isGone) {
      await settle({
        ...entityUnknownRow(pending, RECOVERED_CODE, DELETED_VALUE),
        state: "applied",
      })
      if (pending.adAccountKey !== null) {
        await refreshAccountAfterWrite({
          workspaceId,
          network: payload.network,
          adAccountKey: pending.adAccountKey,
        })
      }
    } else if (read?.state === "ok") {
      await settle(
        read.live.adAccountId === pending.adAccountKey
          ? entityUnknownRow(pending, "writeUnconfirmed", PRESENT_VALUE)
          : entityUnknownRow(pending, "writeUnconfirmed"),
      )
    } else if (request.attempts >= RECOVERY_MAX_ATTEMPTS) {
      await settle(entityUnknownRow(pending, "readBackFailed"))
    } else {
      retry = true
    }
  }
  if (retry) {
    await adsChangeRepository.releaseForRetry({ workspaceId, id: request.id })
    return "retry"
  }
  await adsChangeRepository.finishRequestFromRows({
    workspaceId,
    id: request.id,
    build: (rows) =>
      deleteOutputOf(
        payload ?? { network: "meta", level: "campaign", id: "" },
        rows,
      ),
  })
  return "closed"
}

/**
 * Closes a duplicate whose answer was lost. A copy is a create-type call: no
 * read can tell a copy made by our send from one made by someone else, so
 * nothing is read or sent and the row stays `unknown`: the answer says
 * `unverified` ("check Ads Manager for a copy").
 */
async function recoverDuplicateRequest(
  request: AdsChangeRequestModel,
): Promise<"closed" | "retry"> {
  const { workspaceId } = request
  const parsed = structurePayloadSchema.safeParse(request.payload)
  const payload = parsed.success ? parsed.data : null
  const changes = await adsChangeRepository.listChangesOfRequest({
    workspaceId,
    requestId: request.id,
  })
  const pending = changes.find(isPending)
  if (pending) {
    await adsChangeRepository.settleChanges({
      workspaceId,
      requestId: request.id,
      rows: [entityUnknownRow(pending, "writeUnconfirmed")],
    })
  }
  await adsChangeRepository.finishRequestFromRows({
    workspaceId,
    id: request.id,
    build: (rows) =>
      duplicateOutputOf(
        payload ?? { network: "meta", level: "campaign", id: "" },
        rows,
      ),
  })
  return "closed"
}

/** The recovery of each write procedure. */
const RECOVERIES: Record<
  string,
  ((request: AdsChangeRequestModel) => Promise<"closed" | "retry">) | undefined
> = {
  [STATUS_PROCEDURE]: recoverStatusRequest,
  [UPDATE_ENTITY_PROCEDURE]: recoverEntityChangeRequest,
  [BULK_UPDATE_PROCEDURE]: recoverBulkRequest,
  [DELETE_ENTITY_PROCEDURE]: recoverDeleteRequest,
  [DUPLICATE_ENTITY_PROCEDURE]: recoverDuplicateRequest,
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
      const recover = RECOVERIES[request.procedure]
      if (!recover) {
        logger.error(
          { requestId: request.id, procedure: request.procedure },
          "Ads write recovery: a procedure without a recovery",
        )
        continue
      }
      if ((await recover(request)) === "closed") {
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
