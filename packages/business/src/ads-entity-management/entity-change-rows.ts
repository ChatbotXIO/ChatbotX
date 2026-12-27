import {
  type AdsChangeState,
  SEND_ATTEMPTED_CODE,
} from "@chatbotx.io/database/partials"
import type { AdsChangeRowInput } from "@chatbotx.io/database/repositories/ads-change"
import type { AdsChangeModel } from "@chatbotx.io/database/types"
import type { AdsEntityChangeRow } from "../ads-analytics/network-adapter"
import {
  ALREADY_AT_TARGET_CODE,
  RECOVERED_CODE,
  UNATTRIBUTED_CODE,
} from "./change-rows"
import type { BulkUpdateEntitiesOutput } from "./entity-bulk-schema"
import {
  type EntityChange,
  type EntityChangeCode,
  type EntityChangeField,
  type EntityChangeResult,
  entityChangeCodes,
  publicFieldOf,
  requestedFieldOf,
  type UpdateEntityInput,
  type UpdateEntityOutput,
} from "./entity-change-schema"

export const UPDATE_ENTITY_PROCEDURE = "ads.updateEntity"
/** One object per request: its only row. */
export const ENTITY_ROW_INDEX = 0

/** What the recovery job needs of an entity change request, stored with it. */
export type EntityChangePayload = Pick<
  UpdateEntityInput,
  "network" | "level" | "id" | "change"
>

const FIELDS: readonly EntityChangeField[] = [
  "name",
  "budget",
  "dailyBudget",
  "lifetimeBudget",
  "spendCap",
  "startTime",
  "endTime",
  "bidAmount",
]

const asField = (field: string): EntityChangeField =>
  FIELDS.find((known) => known === field) ?? "name"

/** A target of `change` as history stores it, or null when it needs the live read (a budget's amount is normalised there). */
export const baseOf = (
  payload: EntityChangePayload,
  field: EntityChangeField,
  target: string | null,
  rowIndex: number,
): Pick<
  AdsChangeRowInput,
  "rowIndex" | "network" | "level" | "objectKey" | "field" | "target"
> => ({
  rowIndex,
  network: payload.network,
  level: payload.level,
  objectKey: payload.id,
  field,
  target,
})

/** The row stored just before a send: the change may or may not be made until a later row says. */
export const entityIntentRowOf = (
  payload: EntityChangePayload,
  prepared: {
    adAccountId: string
    field: EntityChangeField
    before: string | null
    target: string
  },
  rowIndex = ENTITY_ROW_INDEX,
): AdsChangeRowInput => ({
  ...baseOf(payload, prepared.field, prepared.target, rowIndex),
  adAccountKey: prepared.adAccountId,
  expected: prepared.before,
  observed: null,
  state: "unknown",
  code: SEND_ATTEMPTED_CODE,
})

const stateOf = (row: AdsEntityChangeRow): AdsChangeState => {
  switch (row.outcome) {
    case "updated":
    case "unchanged":
      return "applied"
    case "accepted":
      return "accepted"
    case "rejected":
      return "rejected"
    case "unverified":
      // A send that may have scheduled its change stays pending (read again after its time) instead of final.
      if (row.atTarget) {
        return "applied"
      }
      return row.effectiveAt ? "accepted" : "unknown"
    default:
      return row.outcome satisfies never
  }
}

const codeOfRow = (row: AdsEntityChangeRow): string | null => {
  if (row.outcome === "unchanged") {
    return ALREADY_AT_TARGET_CODE
  }
  return row.outcome === "unverified" && row.atTarget
    ? UNATTRIBUTED_CODE
    : (row.code ?? null)
}

/** The history row of the answered object; `target` is what was asked for (the normalised text), or null when it was refused before one was settled. */
export const entitySettledRowOf = (
  payload: EntityChangePayload,
  row: AdsEntityChangeRow,
  target: string | null,
  rowIndex = ENTITY_ROW_INDEX,
): AdsChangeRowInput => ({
  ...baseOf(payload, row.historyField, target, rowIndex),
  adAccountKey: row.adAccountId,
  expected: row.before,
  observed: row.after,
  retryAfterSeconds: row.retryAfterSeconds ?? null,
  state: stateOf(row),
  code: codeOfRow(row),
  effectiveAt: row.effectiveAt ? new Date(row.effectiveAt) : null,
})

const isCode = (code: string | null): code is EntityChangeCode =>
  code !== null && (entityChangeCodes.options as string[]).includes(code)

const isUnattributed = (code: string | null): boolean =>
  code === RECOVERED_CODE || code === UNATTRIBUTED_CODE

const periodOf = (field: EntityChangeField) => {
  if (field === "dailyBudget") {
    return "daily" as const
  }
  return field === "lifetimeBudget" ? ("lifetime" as const) : null
}

/** One change as the public answer says it. Recovered and unproven rows never claim we changed it. */
export function resultOfChange(change: AdsChangeModel): EntityChangeResult {
  const field = asField(change.field)
  const shared = {
    id: change.objectKey,
    field: publicFieldOf(field),
    period: periodOf(field),
    adAccountId: change.adAccountKey,
    before: change.expected,
    after: change.observed,
    ...(change.retryAfterSeconds === null
      ? {}
      : { retryAfterSeconds: change.retryAfterSeconds }),
  }
  if (change.state === "rejected") {
    return {
      ...shared,
      outcome: "rejected",
      code: isCode(change.code) ? change.code : "providerUnavailable",
    }
  }
  if (change.state === "accepted" && change.code === "writeUnconfirmed") {
    return {
      ...shared,
      outcome: "unverified",
      code: "writeUnconfirmed",
      ...(change.effectiveAt
        ? { effectiveAt: change.effectiveAt.toISOString() }
        : {}),
    }
  }
  if (change.state === "accepted") {
    return {
      ...shared,
      outcome: "accepted",
      ...(change.effectiveAt
        ? { effectiveAt: change.effectiveAt.toISOString() }
        : {}),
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
    code: isCode(change.code) ? change.code : "writeUnconfirmed",
  }
}

/** The answer of an object whose change was never sent (no history row): refused, nothing changed. */
export const neverSentResult = (
  id: string,
  change: EntityChange,
): EntityChangeResult => ({
  id,
  field: requestedFieldOf(change),
  period: null,
  adAccountId: null,
  before: null,
  after: null,
  outcome: "rejected",
  code: "providerUnavailable",
})

/** The canonical answer of an entity change request, built from its row alone; no row means nothing was sent. */
export function entityChangeOutputOf(
  payload: EntityChangePayload,
  changes: readonly AdsChangeModel[],
): UpdateEntityOutput {
  const change = changes.find((row) => row.rowIndex === ENTITY_ROW_INDEX)
  if (change) {
    return { result: resultOfChange(change) }
  }
  return { result: neverSentResult(payload.id, payload.change) }
}

/** What the recovery job needs of a bulk request, stored with it: the objects and what each was to get. */
export type BulkChangePayload = {
  network: EntityChangePayload["network"]
  level: EntityChangePayload["level"]
  rows: { id: string; change: EntityChange }[]
}

/** The canonical answer of a bulk request, built from its rows alone: one result per input row, in order; a row with no history row was never sent. */
export function bulkOutputOf(
  payload: BulkChangePayload,
  changes: readonly AdsChangeModel[],
): BulkUpdateEntitiesOutput {
  const byIndex = new Map(changes.map((change) => [change.rowIndex, change]))
  return {
    results: payload.rows.map((row, index) => {
      const change = byIndex.get(index)
      return change
        ? resultOfChange(change)
        : neverSentResult(row.id, row.change)
    }),
  }
}
