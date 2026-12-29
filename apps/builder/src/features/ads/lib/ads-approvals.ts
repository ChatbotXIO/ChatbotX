import type {
  ApprovalCode,
  StagedChange,
} from "@chatbotx.io/business/ads-entity-management/approval-schema"
import type { EntityChangeCode } from "@chatbotx.io/business/ads-entity-management/entity-change-schema"

/** A refusal of staging or deciding in words (a miss is a type error). */
export const APPROVAL_REFUSAL_KEYS = {
  permissionMissing: "ads.approvals.refused.permissionMissing",
  approvalNotRequired: "ads.approvals.refused.approvalNotRequired",
  previewRequired: "ads.approvals.refused.previewRequired",
  providerUnavailable: "ads.approvals.refused.providerUnavailable",
  notFound: "ads.approvals.refused.notFound",
  selfApproval: "ads.approvals.refused.selfApproval",
  alreadyDecided: "ads.approvals.refused.alreadyDecided",
  expired: "ads.approvals.refused.expired",
} as const satisfies Record<ApprovalCode, string>

/** The code a dialog shows when it sent a refused change for approval and staging itself was refused. */
export const entityCodeOfStageRefusal = (
  refused: ApprovalCode,
): Extract<
  EntityChangeCode,
  "previewRequired" | "permissionMissing" | "providerUnavailable"
> => {
  switch (refused) {
    case "previewRequired":
      return "previewRequired"
    case "permissionMissing":
      return "permissionMissing"
    default:
      return "providerUnavailable"
  }
}

export const STATE_KEYS = {
  pending: "ads.approvals.state.pending",
  approving: "ads.approvals.state.approving",
  applied: "ads.approvals.state.applied",
  failed: "ads.approvals.state.failed",
  rejected: "ads.approvals.state.rejected",
  expired: "ads.approvals.state.expired",
} as const satisfies Record<StagedChange["state"], string>

type ChangeDescription = {
  key:
    | "ads.approvals.change.rename"
    | "ads.approvals.change.budget"
    | "ads.approvals.change.spendCap"
    | "ads.approvals.change.removeSpendCap"
    | "ads.approvals.change.scheduleStart"
    | "ads.approvals.change.scheduleEnd"
    | "ads.approvals.change.bid"
    | "ads.approvals.change.bulk"
    | "ads.approvals.change.turnOn"
    | "ads.approvals.change.delete"
  values: Record<string, string | number>
}

type Input = Record<string, unknown>
const text = (value: unknown): string => String(value ?? "")

/** How a reader sees an object, an amount and a time: the object's name with its id, the amount in its account's currency, the time in their locale. */
export type StagedChangeDisplay = {
  object: (id: string) => string
  amount: (amount: string, id: string) => string
  time: (at: string) => string
}

/**
 * What a staged change will do, as a message key and its values: the stored
 * input of the direct call, read for its operation. `level` is the noun's key
 * argument the caller resolves (a staged row's own level).
 */
export function describeStagedChange(
  item: Pick<StagedChange, "operation" | "input" | "level">,
  display: StagedChangeDisplay,
): ChangeDescription {
  const input: Input = item.input
  const id = text(input.id)
  const base = { id: display.object(id) }
  switch (item.operation) {
    case "updateEntity": {
      const change = (input.change ?? {}) as Input
      switch (change.kind) {
        case "rename":
          return {
            key: "ads.approvals.change.rename",
            values: { ...base, name: text(change.name) },
          }
        case "budget":
          return {
            key: "ads.approvals.change.budget",
            values: {
              ...base,
              amount: display.amount(text(change.amount), id),
            },
          }
        case "spendCap":
          return {
            key: "ads.approvals.change.spendCap",
            values: {
              ...base,
              amount: display.amount(text(change.amount), id),
            },
          }
        case "removeSpendCap":
          return { key: "ads.approvals.change.removeSpendCap", values: base }
        case "schedule":
          return {
            key:
              change.edge === "start"
                ? "ads.approvals.change.scheduleStart"
                : "ads.approvals.change.scheduleEnd",
            values: { ...base, at: display.time(text(change.at)) },
          }
        default:
          return {
            key: "ads.approvals.change.bid",
            values: {
              ...base,
              amount: display.amount(text(change.amount), id),
            },
          }
      }
    }
    case "bulkUpdateEntities":
      return {
        key: "ads.approvals.change.bulk",
        values: {
          count: Array.isArray(input.rows) ? input.rows.length : 0,
        },
      }
    case "updateEntityStatus":
      return {
        key: "ads.approvals.change.turnOn",
        values: { count: Array.isArray(input.ids) ? input.ids.length : 0 },
      }
    case "deleteEntity":
      return { key: "ads.approvals.change.delete", values: base }
    default:
      return item.operation satisfies never
  }
}

/** The changes inside a bulk change, one per row, so the approver reads what each object gets. */
export function stagedChangeParts(
  item: Pick<StagedChange, "operation" | "input" | "level">,
  display: StagedChangeDisplay,
): ChangeDescription[] {
  const rows = item.input.rows
  if (item.operation !== "bulkUpdateEntities" || !Array.isArray(rows)) {
    return []
  }
  return rows.map((row: Input) =>
    describeStagedChange(
      {
        operation: "updateEntity",
        level: item.level,
        input: row,
      },
      display,
    ),
  )
}

/** The objects a turn-on switches on, for the approver to read. */
export function stagedChangeIds(
  item: Pick<StagedChange, "operation" | "input">,
  display: StagedChangeDisplay,
): string[] {
  const ids = item.input.ids
  return item.operation === "updateEntityStatus" && Array.isArray(ids)
    ? ids.map((id) => display.object(String(id)))
    : []
}

type AnsweredRow = { outcome?: unknown }

/** The rows of a write's answer: a bulk or a status call answers `results`, an update or a delete one `result`. */
function answeredRowsOf(result: Record<string, unknown> | null): AnsweredRow[] {
  if (Array.isArray(result?.results)) {
    return result.results as AnsweredRow[]
  }
  return result?.result ? [result.result as AnsweredRow] : []
}

/** Whether the write's answer was clean: every row changed, was already there, or was deleted (none refused or unconfirmed). */
export function isCleanResult(result: Record<string, unknown> | null): boolean {
  const rows = answeredRowsOf(result)
  return (
    rows.length > 0 &&
    rows.every((row) =>
      ["updated", "unchanged", "deleted"].includes(String(row.outcome)),
    )
  )
}
