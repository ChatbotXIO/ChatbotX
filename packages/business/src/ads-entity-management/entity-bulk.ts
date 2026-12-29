import { adsChangeRepository } from "@chatbotx.io/database/repositories/ads-change"
import type { AdsEntityChangeRow } from "../ads-analytics/network-adapter"
import { adsAdapterOf } from "../ads-analytics/network-adapter"
import { logger } from "../logger"
import { categoryOfBulk } from "./approval-classify"
import { approvalGate, type WriteOptions } from "./approval-gate"
import { hasUnresolvedIntent } from "./change-rows"
import { conflictingRows } from "./entity-bulk-derive"
import { bulkInputPartsOf, decodeBoundFields } from "./entity-bulk-preview"
import {
  BULK_UPDATE_PROCEDURE,
  type BulkUpdateEntitiesInput,
  type BulkUpdateEntitiesOutput,
  bulkUpdateEntitiesInputSchema,
  bulkUpdateEntitiesOutputSchema,
} from "./entity-bulk-schema"
import { admissionCode, toResult } from "./entity-change"
import {
  type BulkChangePayload,
  bulkOutputOf,
  type EntityChangePayload,
  entitySettledRowOf,
  neverSentResult,
} from "./entity-change-rows"
import {
  type EntityChange,
  type EntityChangeCode,
  type EntityChangeResult,
  requestedFieldOf,
} from "./entity-change-schema"
import { sendEntityRow, settleEntityRow } from "./entity-change-send"
import { recordFieldsInInventory } from "./inventory-record"
import { spendPreviewToken } from "./preview-token"
import { refreshAccountAfterWrite } from "./refresh-after-write"
import { getSpendGuardRails, guardSettingsOf } from "./spend-guard-rails-read"
import { admitWriteCall } from "./write-admission"
import {
  type AdsWriteActor,
  claimWriteRequest,
  findStoredWriteAnswer,
  fingerprintOf,
} from "./write-claim"

type WorkspaceInput<T> = T & { workspaceId: string }

const refusedResults = (
  rows: BulkUpdateEntitiesInput["rows"],
  code: EntityChangeCode,
  retryAfterSeconds?: number,
): BulkUpdateEntitiesOutput => ({
  results: rows.map((row) => ({
    ...neverSentResult(row.id, row.change),
    code,
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  })),
})

/** The row's outcome as history stores it when the row was refused before anything was read or sent. */
const refusedRow = (
  id: string,
  change: EntityChange,
  code: EntityChangeCode,
): AdsEntityChangeRow => ({
  id,
  outcome: "rejected",
  field: requestedFieldOf(change),
  historyField: requestedFieldOf(change),
  adAccountId: null,
  before: null,
  after: null,
  code,
})

/**
 * A row's send threw outside the writer's own boundaries: if a row of it is
 * stored (an intent: the send may have happened, so it stays `unknown` for the
 * recovery job and is never retried here; or an outcome) it stands; if none is,
 * nothing was sent and the row is a definite refusal. One row's failure never stops the others.
 */
async function settleThrownRow(input: {
  workspaceId: string
  requestId: string
  rowIndex: number
  payload: EntityChangePayload
  err: unknown
}): Promise<void> {
  const { workspaceId, requestId, rowIndex, payload, err } = input
  const { id, change } = payload
  logger.error(
    { err, workspaceId, requestId, rowIndex },
    "Ads bulk change: a row failed unexpectedly",
  )
  try {
    const stored = await adsChangeRepository.listChangesOfRequest({
      workspaceId,
      requestId,
    })
    // Any stored row (an intent, or an outcome) is the truth about this object: only a row nothing was stored for is a definite refusal.
    if (stored.some((row) => row.rowIndex === rowIndex)) {
      return
    }
  } catch (readErr) {
    // Cannot tell: leave the row without a verdict so the request stays open for the recovery job.
    logger.error(
      { err: readErr, workspaceId, requestId },
      "Ads bulk change: history unreadable",
    )
    return
  }
  await settleEntityRow(
    { workspaceId, requestId },
    entitySettledRowOf(
      payload,
      refusedRow(id, change, "providerUnavailable"),
      null,
      rowIndex,
    ),
  )
}

/**
 * `ads.bulkUpdateEntities`: up to 50 explicit changes (the `applicable` rows of
 * `ads.previewBulkChange`) of one network and level, ONE request under one
 * key with one history row per input row. The order is the single change's:
 * a key already used answers with the stored answer (before write admission),
 * a call past admission claims and sends nothing, the durable request is
 * claimed BEFORE anything is sent, and only then is the preview token spent
 * (so a retry that lost the race to its twin is answered by the durable
 * request, never by a refused token). Rows run one after another in input
 * order through the same pipeline as `ads.updateEntity` (live read, stale and
 * guard rail decision, intent row, one send under the object's slot, read
 * back): each row is judged on its own, a raise is counted in the 24-hour
 * ledger before it is sent so later rows meet the total of the earlier ones,
 * and nothing rolls back. Two rows that write the same resource are refused
 * (`conflictingTargets`), never sent twice.
 */
export async function updateAdsBulkEntities(
  raw: WorkspaceInput<BulkUpdateEntitiesInput>,
  actor: AdsWriteActor,
  options: WriteOptions = {},
): Promise<BulkUpdateEntitiesOutput> {
  const { workspaceId, ...rest } = raw
  const input = bulkUpdateEntitiesInputSchema.parse(rest)
  const { network, level, rows } = input
  const idempotencyKey = options.idempotencyKey ?? null
  const fingerprint = await fingerprintOf([
    BULK_UPDATE_PROCEDURE,
    ...bulkInputPartsOf(network, level, rows),
  ])
  const stored = await findStoredWriteAnswer({
    workspaceId,
    actor,
    procedure: BULK_UPDATE_PROCEDURE,
    idempotencyKey,
    fingerprint,
  })
  if (stored) {
    return bulkUpdateEntitiesOutputSchema.parse(stored.result)
  }
  const approvalRefusal = await approvalGate({
    workspaceId,
    category: categoryOfBulk(rows),
    approved: options.approved,
  })
  if (approvalRefusal) {
    return refusedResults(rows, approvalRefusal)
  }
  const admission = await admitWriteCall({ workspaceId })
  if (!admission.admitted) {
    return refusedResults(
      rows,
      admissionCode(admission),
      admission.retryAfterSeconds,
    )
  }
  const writer = adsAdapterOf(network)?.updateEntity
  if (!writer) {
    return refusedResults(rows, "notSupported")
  }
  const payload: BulkChangePayload = {
    network,
    level,
    rows: rows.map(({ id, change }) => ({ id, change })),
  }
  const claim = await claimWriteRequest({
    workspaceId,
    actor,
    procedure: BULK_UPDATE_PROCEDURE,
    idempotencyKey,
    fingerprint,
    payload,
  })
  if (claim.kind === "unavailable") {
    return refusedResults(rows, "providerUnavailable")
  }
  if (claim.kind === "replay") {
    return bulkUpdateEntitiesOutputSchema.parse(claim.result)
  }
  const { requestId } = claim
  const whole = options.approved
    ? {
        refused: null,
        fields: decodeBoundFields(
          options.approved.previewBound ?? undefined,
          rows.length,
        ),
      }
    : await checkToken(input, workspaceId, actor)
  const conflicts = conflictingRows(rows)
  // What each row came to as far as this process knows, for an answer when the stored rows cannot be read.
  const known: EntityChangeResult[] = rows.map((row) =>
    neverSentResult(row.id, row.change),
  )
  const touched = new Map<string, { adAccountKey: string }>()
  for (const [rowIndex, row] of rows.entries()) {
    const refusal = whole.refused ?? conflicts.get(rowIndex)
    if (refusal) {
      known[rowIndex] = {
        ...neverSentResult(row.id, row.change),
        code: refusal,
      }
      await settleEntityRow(
        { workspaceId, requestId },
        entitySettledRowOf(
          { network, level, id: row.id, change: row.change },
          refusedRow(row.id, row.change, refusal),
          null,
          rowIndex,
        ),
      )
      continue
    }
    try {
      const sent = await sendEntityRow({
        workspaceId,
        actor,
        requestId,
        rowIndex,
        payload: { network, level, id: row.id, change: row.change },
        expected: row.expected,
        confirmSpend: input.confirmSpend === true,
        previewedField: whole.fields[rowIndex],
        // Read again for every row: the batch takes minutes, and a lowered maximum must stop the rows after it.
        settings: guardSettingsOf(await getSpendGuardRails(workspaceId)),
        writer,
      })
      known[rowIndex] = toResult(sent)
      await recordRowEffects({ workspaceId, network, level, row: sent }).catch(
        (err: unknown) =>
          logger.error(
            { err, workspaceId, requestId, rowIndex },
            "Ads bulk change: the read-back was not stored in the inventory",
          ),
      )
      if (
        sent.adAccountId !== null &&
        (sent.outcome === "updated" ||
          sent.outcome === "accepted" ||
          sent.outcome === "unverified")
      ) {
        touched.set(sent.adAccountId, { adAccountKey: sent.adAccountId })
      }
    } catch (err) {
      // Whether it was sent is not known here: never claim it was not.
      known[rowIndex] = {
        ...neverSentResult(row.id, row.change),
        outcome: "unverified",
        code: "writeUnconfirmed",
      }
      await settleThrownRow({
        workspaceId,
        requestId,
        rowIndex,
        payload: { network, level, id: row.id, change: row.change },
        err,
      })
    }
  }
  await Promise.all(
    [...touched.values()].map(({ adAccountKey }) =>
      refreshAccountAfterWrite({ workspaceId, network, adAccountKey }),
    ),
  )
  try {
    const closed = await adsChangeRepository.finishRequestFromRows({
      workspaceId,
      id: requestId,
      canClose: (changes) => !hasUnresolvedIntent(changes),
      build: (changes) => bulkOutputOf(payload, changes),
    })
    if (closed) {
      return bulkUpdateEntitiesOutputSchema.parse(closed)
    }
  } catch (err) {
    logger.error(
      { err, workspaceId, requestId },
      "Ads bulk change: request not closed; the recovery job closes it",
    )
  }
  const settledRows = await rowsOf(workspaceId, requestId)
  return settledRows ? bulkOutputOf(payload, settledRows) : { results: known }
}

/** The request's history rows, or null when they cannot be read (the answer then comes from what this call saw). */
const rowsOf = async (workspaceId: string, requestId: string) => {
  try {
    return await adsChangeRepository.listChangesOfRequest({
      workspaceId,
      requestId,
    })
  } catch (err) {
    logger.error(
      { err, workspaceId, requestId },
      "Ads bulk change: rows unreadable",
    )
    return null
  }
}

/** Stores one row's read-back in the inventory (the fenced writer); a failure is the writer's to log. */
async function recordRowEffects(input: {
  workspaceId: string
  network: BulkUpdateEntitiesInput["network"]
  level: BulkUpdateEntitiesInput["level"]
  row: AdsEntityChangeRow
}): Promise<void> {
  const { workspaceId, network, level, row } = input
  if (row.adAccountId !== null && row.observedAt && row.inventory) {
    await recordFieldsInInventory({
      workspaceId,
      network,
      level,
      objects: [
        {
          adAccountKey: row.adAccountId,
          objectKey: row.id,
          observedAt: row.observedAt,
          fields: row.inventory,
        },
      ],
    })
  }
}

/** Spends the preview token for exactly these rows: the verdict for the whole call, and each row's field the preview settled. */
export async function checkToken(
  input: BulkUpdateEntitiesInput,
  workspaceId: string,
  actor: AdsWriteActor,
): Promise<{
  refused: EntityChangeCode | null
  fields: ReturnType<typeof decodeBoundFields>
}> {
  const none = (refused: EntityChangeCode) => ({
    refused,
    fields: decodeBoundFields(undefined, input.rows.length),
  })
  try {
    const checked = await spendPreviewToken({
      token: input.previewToken,
      workspaceId,
      actor,
      procedure: BULK_UPDATE_PROCEDURE,
      inputParts: bulkInputPartsOf(input.network, input.level, input.rows),
    })
    return checked.valid
      ? {
          refused: null,
          fields: decodeBoundFields(checked.bound, input.rows.length),
        }
      : none("previewRequired")
  } catch (err) {
    logger.warn({ err }, "Ads bulk change: preview token store unavailable")
    return none("providerUnavailable")
  }
}
