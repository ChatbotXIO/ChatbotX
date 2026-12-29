import {
  type AdsChangeRowInput,
  adsChangeRepository,
} from "@chatbotx.io/database/repositories/ads-change"
import type {
  AdsEntityChangeHooks,
  AdsEntityChangeRow,
  AdsEntityChangeWriter,
} from "../ads-analytics/network-adapter"
import { auditService } from "../audit/service"
import { logger } from "../logger"
import {
  type ActivationGuard,
  checkRaise,
  countRaise,
  releaseActivation,
  settleActivation,
} from "./activation"
import { type ChangeContext, decideChange } from "./entity-change-decision"
import {
  type EntityChangePayload,
  entityIntentRowOf,
  entitySettledRowOf,
} from "./entity-change-rows"
import type { EntityChangeField } from "./entity-change-schema"
import type { SpendGuardSettings } from "./spend-guard"
import type { AdsWriteActor } from "./write-claim"

const BUILDER_AUDIT_SOURCE = "builder"

/** One object's change inside a claimed request: which request and which row of it, and what the caller asked. */
export type EntityRowRequest = {
  workspaceId: string
  actor: AdsWriteActor
  requestId: string
  rowIndex: number
  payload: EntityChangePayload
  expected?: string
  confirmSpend: boolean
  /** The field the preview decided (a budget's kind): another one now is `stale`. */
  previewedField?: EntityChangeField
  settings: SpendGuardSettings
  writer: AdsEntityChangeWriter
}

const describeRow = (
  payload: EntityChangePayload,
  requestId: string | null,
  row: AdsEntityChangeRow,
): string =>
  JSON.stringify({
    requestId,
    network: payload.network,
    level: payload.level,
    id: row.id,
    adAccountId: row.adAccountId,
    field: row.historyField,
    outcome: row.outcome,
    code: row.code ?? null,
    before: row.before,
    after: row.after,
  })

/** One audit entry; one that could not be queued is logged at error (a change to live ads with no trail). */
async function auditRow(
  request: EntityRowRequest,
  row: AdsEntityChangeRow,
): Promise<void> {
  const { workspaceId, actor, requestId, payload } = request
  const queued = await auditService.record({
    action: "update",
    detail: `ads entity change: ${describeRow(payload, requestId, row)}`,
    workspaceId,
    ...(actor.via === "builder"
      ? { userId: actor.userId, source: BUILDER_AUDIT_SOURCE }
      : {}),
  })
  if (!queued) {
    logger.error(
      { workspaceId, network: payload.network, id: row.id },
      "Ads entity change: audit entry not queued",
    )
  }
}

/**
 * Sends ONE object's change inside a claimed request: the intent row is stored
 * just before the one send (decided on a live read taken with the object's slot
 * held, the spend guard rails judged on it, a raise counted in the 24-hour
 * ledger before it is sent), the outcome row and the audit entry after. Shared
 * by `ads.updateEntity` (row 0) and `ads.bulkUpdateEntities` (row N): a bulk
 * row is judged exactly like a single change.
 */
export async function sendEntityRow(
  request: EntityRowRequest,
): Promise<AdsEntityChangeRow> {
  const { workspaceId, requestId, rowIndex, payload } = request
  const context: ChangeContext = {
    workspaceId,
    network: payload.network,
    level: payload.level,
    id: payload.id,
    change: payload.change,
    expected: request.expected,
    previewedField: request.previewedField,
    settings: request.settings,
    checkRaise,
  }
  let decidedTarget: string | null = null
  // What a raise counted in the 24-hour ledger before it was sent (taken back only on a definite refusal).
  let countedRaise: Extract<ActivationGuard, { kind: "proceed" }> | null = null
  const hooks: AdsEntityChangeHooks = {
    decide: async (live) => {
      // The writer decides twice (on the first read, then again under the
      // object's slot). A raise counted by the first decision is taken back
      // before the second one judges and counts it, so the ledger holds only
      // the final decision and a later refusal can still release it.
      if (countedRaise) {
        await releaseActivation({ workspaceId, guard: countedRaise })
        countedRaise = null
      }
      const { decision, raise } = await decideChange(
        { ...context, confirmSpend: request.confirmSpend },
        live,
      )
      if (decision.kind !== "send") {
        decidedTarget = null
        return decision
      }
      decidedTarget = decision.target
      if (raise) {
        const counted = await countRaise(raise)
        if (counted.kind === "refused") {
          decidedTarget = null
          return {
            kind: "refuse",
            code: counted.code,
            before: decision.before,
            field: decision.field,
          }
        }
        countedRaise = counted.guard
      }
      return decision
    },
    prepared: async (prepared) => {
      try {
        return await adsChangeRepository.settleChanges({
          workspaceId,
          requestId,
          rows: [entityIntentRowOf(payload, prepared, rowIndex)],
          requireOpenRequest: true,
        })
      } catch (err) {
        logger.error(
          { err, workspaceId, requestId },
          "Ads entity change: intent row not stored; nothing is sent",
        )
        return false
      }
    },
  }
  const row = await request.writer(
    {
      workspaceId,
      level: payload.level,
      id: payload.id,
      change: payload.change,
    },
    hooks,
  )
  if (countedRaise) {
    await settleActivation({
      workspaceId,
      guard: countedRaise,
      rows: [{ id: payload.id, outcome: row.outcome }],
    })
  }
  await settleEntityRow(
    request,
    entitySettledRowOf(payload, row, decidedTarget, rowIndex),
  )
  await auditRow(request, row)
  return row
}

/** Stores a row's outcome; a failure to store it is logged (the recovery job reads the object back). */
export async function settleEntityRow(
  request: Pick<EntityRowRequest, "workspaceId" | "requestId">,
  row: AdsChangeRowInput,
): Promise<void> {
  try {
    await adsChangeRepository.settleChanges({
      workspaceId: request.workspaceId,
      requestId: request.requestId,
      rows: [row],
    })
  } catch (err) {
    logger.error(
      { err, workspaceId: request.workspaceId, requestId: request.requestId },
      "Ads entity change: history row not stored; the recovery job reads the object back",
    )
  }
}
