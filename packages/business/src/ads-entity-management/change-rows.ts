import {
  type AdsChangeState,
  SEND_ATTEMPTED_CODE,
} from "@chatbotx.io/database/partials"
import type { AdsChangeRowInput } from "@chatbotx.io/database/repositories/ads-change"
import type { AdsChangeModel } from "@chatbotx.io/database/types"
import type {
  AdsStatusPreparedRow,
  AdsStatusWriteRow,
} from "../ads-analytics/network-adapter"
import {
  type EntityStatusCode,
  type EntityStatusResult,
  entityStatusCodes,
  type UpdateEntityStatusInput,
  type UpdateEntityStatusOutput,
} from "./schema"

/** `applied` without a send: the object already was at the target. */
export const ALREADY_AT_TARGET_CODE = "alreadyAtTarget"
/** `applied` by the recovery job: a read showed the target, but we cannot say our send did it. */
export const RECOVERED_CODE = "recovered"
/** `applied` by the live call whose send's answer was lost: the read-back shows the target, we cannot say our send did it. */
export const UNATTRIBUTED_CODE = "unattributed"

/** An `applied` row whose change we cannot attribute to our send: the public answer says `unverified`, never `updated`. */
const isUnattributed = (code: string | null): boolean =>
  code === RECOVERED_CODE || code === UNATTRIBUTED_CODE

export const STATUS_PROCEDURE = "ads.updateEntityStatus"
export const STATUS_FIELD = "status"

/** What the recovery job needs of a status request, stored with it. */
export type StatusRequestPayload = Pick<
  UpdateEntityStatusInput,
  "network" | "level" | "ids" | "status"
>

type StatusRowContext = StatusRequestPayload

const baseOf = (
  context: StatusRowContext,
  id: string,
): Pick<
  AdsChangeRowInput,
  "rowIndex" | "network" | "level" | "objectKey" | "field" | "target"
> => ({
  rowIndex: context.ids.indexOf(id),
  network: context.network,
  level: context.level,
  objectKey: id,
  field: STATUS_FIELD,
  target: context.status,
})

/** The row stored just before a send: the change may or may not be made until a later row says. */
export const intentRowOf = (
  context: StatusRowContext,
  prepared: AdsStatusPreparedRow,
): AdsChangeRowInput => ({
  ...baseOf(context, prepared.id),
  adAccountKey: prepared.adAccountId,
  expected: prepared.before,
  observed: null,
  state: "unknown",
  code: SEND_ATTEMPTED_CODE,
})

const stateOf = (row: AdsStatusWriteRow): AdsChangeState => {
  switch (row.outcome) {
    case "updated":
    case "unchanged":
      return "applied"
    case "rejected":
      return "rejected"
    case "unverified":
      // The read-back shows the target: the change is made, only its cause is unproven.
      return row.atTarget ? "applied" : "unknown"
    default:
      return row.outcome satisfies never
  }
}

const codeOfRow = (row: AdsStatusWriteRow): string | null => {
  if (row.outcome === "unchanged") {
    return ALREADY_AT_TARGET_CODE
  }
  return row.outcome === "unverified" && row.atTarget
    ? UNATTRIBUTED_CODE
    : (row.code ?? null)
}

/** The history row of one answered object. */
export const settledRowOf = (
  context: StatusRowContext,
  row: AdsStatusWriteRow,
): AdsChangeRowInput => ({
  ...baseOf(context, row.id),
  adAccountKey: row.adAccountId,
  expected: row.before?.configuredStatus ?? null,
  observed: row.configuredStatus,
  observedEffective: row.effectiveStatus,
  retryAfterSeconds: row.retryAfterSeconds ?? null,
  state: stateOf(row),
  code: codeOfRow(row),
})

const isPublicCode = (code: string | null): code is EntityStatusCode =>
  code !== null && (entityStatusCodes.options as string[]).includes(code)

/** One change as the public answer says it. Recovered and unproven rows never claim we changed it. */
function resultOfChange(change: AdsChangeModel): EntityStatusResult {
  const shared = {
    id: change.objectKey,
    adAccountId: change.adAccountKey,
    configuredStatus: change.observed,
    effectiveStatus: change.observedEffective,
    ...(change.retryAfterSeconds === null
      ? {}
      : { retryAfterSeconds: change.retryAfterSeconds }),
  }
  if (change.state === "rejected") {
    return {
      ...shared,
      outcome: "rejected",
      code: isPublicCode(change.code) ? change.code : "providerUnavailable",
    }
  }
  if (change.state === "applied" && change.code === ALREADY_AT_TARGET_CODE) {
    return { ...shared, outcome: "unchanged" }
  }
  if (change.state === "applied" && !isUnattributed(change.code)) {
    return { ...shared, outcome: "updated" }
  }
  return {
    ...shared,
    outcome: "unverified",
    code: isPublicCode(change.code) ? change.code : "writeUnconfirmed",
  }
}

/**
 * The canonical answer of a status request, built from its rows alone: one per
 * requested id, in order. An id with no row was never sent (the intent row is
 * stored before any send), so it is refused as `providerUnavailable`.
 */
export function statusOutputOf(
  payload: StatusRequestPayload,
  changes: readonly AdsChangeModel[],
): UpdateEntityStatusOutput {
  const byIndex = new Map(changes.map((change) => [change.rowIndex, change]))
  return {
    results: payload.ids.map((id, index) => {
      const change = byIndex.get(index)
      return change
        ? resultOfChange(change)
        : {
            id,
            outcome: "rejected",
            adAccountId: null,
            configuredStatus: null,
            effectiveStatus: null,
            code: "providerUnavailable",
          }
    }),
  }
}

/** A request still holding an intent whose outcome nobody stored: it stays open for the recovery job. */
export const hasUnresolvedIntent = (
  changes: readonly AdsChangeModel[],
): boolean =>
  changes.some(
    (change) =>
      change.state === "unknown" && change.code === SEND_ATTEMPTED_CODE,
  )
