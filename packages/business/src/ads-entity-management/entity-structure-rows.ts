import {
  type AdsChangeState,
  SEND_ATTEMPTED_CODE,
} from "@chatbotx.io/database/partials"
import type { AdsChangeRowInput } from "@chatbotx.io/database/repositories/ads-change"
import type { AdsChangeModel } from "@chatbotx.io/database/types"
import type {
  AdsEntityDeleteRow,
  AdsEntityDuplicateRow,
} from "../ads-analytics/network-adapter"
import { RECOVERED_CODE, UNATTRIBUTED_CODE } from "./change-rows"
import {
  type EntityChangeCode,
  entityChangeCodes,
} from "./entity-change-schema"
import {
  type DeleteEntityInput,
  type DeleteEntityOutput,
  type DuplicateEntityCode,
  type DuplicateEntityInput,
  type DuplicateEntityOutput,
  duplicateEntityCodes,
} from "./entity-structure-schema"

/** The one row of a delete or a duplicate request: one object per request. */
export const STRUCTURE_ROW_INDEX = 0

/** The history `field` of each operation, and what its `target` and `observed` hold. */
export const DELETE_FIELD = "delete"
/** A confirmed delete reads `deleted` (target and observed); an object still there reads `present`. */
export const DELETED_VALUE = "deleted"
export const PRESENT_VALUE = "present"
export const DUPLICATE_FIELD = "duplicate"

/** Meta still answers a by-id read of a deleted ad, with `DELETED` as its own switch: for a delete that object is gone. */
export const isDeletedLive = (live: { configuredStatus: string | null }) =>
  live.configuredStatus?.toUpperCase() === "DELETED"

/** What the recovery job needs of a delete request, stored with it. */
export type DeletePayload = Pick<DeleteEntityInput, "network" | "level" | "id">
/** What the recovery job needs of a duplicate request, stored with it. */
export type DuplicatePayload = Pick<
  DuplicateEntityInput,
  "network" | "level" | "id" | "deepCopy"
>

type Payload = DeletePayload

const baseOf = (payload: Payload, field: string, target: string) => ({
  rowIndex: STRUCTURE_ROW_INDEX,
  network: payload.network,
  level: payload.level,
  objectKey: payload.id,
  field,
  target,
})

/** The row stored just before a send: the object may or may not be changed until a later row says. */
export const structureIntentRowOf = (
  payload: Payload,
  field: string,
  adAccountId: string,
  vendorRequestId?: string,
): AdsChangeRowInput => ({
  ...baseOf(
    payload,
    field,
    field === DELETE_FIELD ? DELETED_VALUE : payload.id,
  ),
  adAccountKey: adAccountId,
  expected: null,
  observed: null,
  state: "unknown",
  code: SEND_ATTEMPTED_CODE,
  vendorRequestId: vendorRequestId ?? null,
})

/** The history row of a delete's answer. */
export const deleteSettledRowOf = (
  payload: DeletePayload,
  row: AdsEntityDeleteRow,
): AdsChangeRowInput => {
  const isGone = row.outcome === "deleted" || row.atTarget === true
  const state: AdsChangeState = (() => {
    switch (row.outcome) {
      case "deleted":
        return "applied"
      case "rejected":
        return "rejected"
      case "unverified":
        return row.atTarget ? "applied" : "unknown"
      default:
        return row.outcome satisfies never
    }
  })()
  return {
    ...baseOf(payload, DELETE_FIELD, DELETED_VALUE),
    adAccountKey: row.adAccountId,
    expected: null,
    observed: isGone ? DELETED_VALUE : null,
    retryAfterSeconds: row.retryAfterSeconds ?? null,
    state,
    code:
      row.outcome === "unverified" && row.atTarget
        ? UNATTRIBUTED_CODE
        : (row.code ?? null),
  }
}

const DUPLICATE_STATE = {
  created: "applied",
  // The network took the copy as a task: the reconciliation polls it.
  accepted: "accepted",
  rejected: "rejected",
  // A copy that may exist: no read can attribute it to our send.
  unverified: "unknown",
} as const satisfies Record<AdsEntityDuplicateRow["outcome"], AdsChangeState>

/** The history row of a duplicate's answer: `observed` is the copy's id. */
export const duplicateSettledRowOf = (
  payload: DuplicatePayload,
  row: AdsEntityDuplicateRow,
): AdsChangeRowInput => ({
  ...baseOf(payload, DUPLICATE_FIELD, payload.id),
  adAccountKey: row.adAccountId,
  expected: null,
  observed: row.copyId,
  retryAfterSeconds: row.retryAfterSeconds ?? null,
  state: DUPLICATE_STATE[row.outcome],
  code: row.code ?? null,
  vendorTaskId: row.taskId ?? null,
  vendorRequestId: row.vendorRequestId ?? null,
})

const isCode = (code: string | null): code is DuplicateEntityCode =>
  code !== null && (duplicateEntityCodes.options as string[]).includes(code)

const isDeleteCode = (code: string | null): code is EntityChangeCode =>
  code !== null && (entityChangeCodes.options as string[]).includes(code)

const rowOf = (changes: readonly AdsChangeModel[]) =>
  changes.find((change) => change.rowIndex === STRUCTURE_ROW_INDEX)

const isUnattributed = (code: string | null): boolean =>
  code === RECOVERED_CODE || code === UNATTRIBUTED_CODE

/** The canonical answer of a delete request, built from its row alone; no row means nothing was sent. */
export function deleteOutputOf(
  payload: DeletePayload,
  changes: readonly AdsChangeModel[],
): DeleteEntityOutput {
  const change = rowOf(changes)
  if (!change) {
    return {
      result: {
        id: payload.id,
        outcome: "rejected",
        adAccountId: null,
        code: "providerUnavailable",
      },
    }
  }
  const shared = {
    id: change.objectKey,
    adAccountId: change.adAccountKey,
    ...(change.retryAfterSeconds === null
      ? {}
      : { retryAfterSeconds: change.retryAfterSeconds }),
  }
  if (change.state === "rejected") {
    return {
      result: {
        ...shared,
        outcome: "rejected",
        code: isDeleteCode(change.code) ? change.code : "providerUnavailable",
      },
    }
  }
  if (change.state === "applied" && !isUnattributed(change.code)) {
    return { result: { ...shared, outcome: "deleted" } }
  }
  return {
    result: {
      ...shared,
      outcome: "unverified",
      code: isDeleteCode(change.code) ? change.code : "writeUnconfirmed",
    },
  }
}

/** The canonical answer of a duplicate request, built from its row alone. */
export function duplicateOutputOf(
  payload: DuplicatePayload,
  changes: readonly AdsChangeModel[],
): DuplicateEntityOutput {
  const change = rowOf(changes)
  if (!change) {
    return {
      result: {
        id: payload.id,
        outcome: "rejected",
        adAccountId: null,
        copyId: null,
        code: "providerUnavailable",
      },
    }
  }
  const shared = {
    id: change.objectKey,
    adAccountId: change.adAccountKey,
    ...(change.retryAfterSeconds === null
      ? {}
      : { retryAfterSeconds: change.retryAfterSeconds }),
  }
  if (change.state === "rejected") {
    return {
      result: {
        ...shared,
        outcome: "rejected",
        copyId: null,
        code: isCode(change.code) ? change.code : "providerUnavailable",
      },
    }
  }
  if (change.state === "applied" && change.observed !== null) {
    return {
      result: { ...shared, outcome: "created", copyId: change.observed },
    }
  }
  if (change.state === "accepted") {
    return {
      result: {
        ...shared,
        outcome: "accepted",
        copyId: null,
        taskId: change.vendorTaskId,
      },
    }
  }
  return {
    result: {
      ...shared,
      outcome: "unverified",
      copyId: null,
      code: isCode(change.code) ? change.code : "writeUnconfirmed",
    },
  }
}
