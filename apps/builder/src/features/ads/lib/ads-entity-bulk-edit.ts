import {
  type BulkOperation,
  type PreviewBulkChangeOutput,
  percentBasisPoints,
} from "@chatbotx.io/business/ads-entity-management/entity-bulk-schema"
import { toAmountText } from "./ads-entity-change"

export const BULK_EDIT_KINDS = [
  "rename",
  "findReplace",
  "setBudget",
  "changeBudgetPercent",
  "shiftStart",
  "shiftEnd",
] as const
export type BulkEditKind = (typeof BULK_EDIT_KINDS)[number]

/** What each operation is called in the picker (a miss is a type error). */
export const BULK_EDIT_KIND_KEYS = {
  rename: "ads.entity.bulkEdit.renameOp",
  findReplace: "ads.entity.bulkEdit.findReplaceOp",
  setBudget: "ads.entity.bulkEdit.budgetOp",
  changeBudgetPercent: "ads.entity.bulkEdit.percentOp",
  shiftStart: "ads.entity.bulkEdit.startOp",
  shiftEnd: "ads.entity.bulkEdit.endOp",
} as const satisfies Record<BulkEditKind, string>

/** What the person has typed for the operation they picked. */
export type BulkEditDraft = {
  kind: BulkEditKind
  template: string
  find: string
  replace: string
  amount: string
  percent: string
  days: string
  hours: string
}

export const EMPTY_BULK_EDIT_DRAFT: BulkEditDraft = {
  kind: "rename",
  template: "",
  find: "",
  replace: "",
  amount: "",
  percent: "",
  days: "",
  hours: "",
}

const WHOLE_NUMBER = /^-?\d{1,4}$/

/** A typed whole number of days or hours (empty is 0), or null when it is not one. */
function shiftOf(typed: string): number | null {
  const text = typed.trim()
  if (text === "") {
    return 0
  }
  return WHOLE_NUMBER.test(text) ? Number(text) : null
}

/** The operation the API takes for what was typed, or null while it is incomplete or not valid (the Check button stays off). */
export function operationOf(draft: BulkEditDraft): BulkOperation | null {
  switch (draft.kind) {
    case "rename":
      return draft.template.trim() === ""
        ? null
        : { kind: "rename", template: draft.template }
    case "findReplace":
      return draft.find === ""
        ? null
        : { kind: "findReplace", find: draft.find, replace: draft.replace }
    case "setBudget": {
      const amount = toAmountText(draft.amount)
      return amount === null ? null : { kind: "setBudget", amount }
    }
    case "changeBudgetPercent": {
      const percent = draft.percent.trim()
      return percentBasisPoints(percent) === null
        ? null
        : { kind: "changeBudgetPercent", percent }
    }
    case "shiftStart":
    case "shiftEnd": {
      const days = shiftOf(draft.days)
      const hours = shiftOf(draft.hours)
      return days === null || hours === null || (days === 0 && hours === 0)
        ? null
        : {
            kind: "shiftSchedule",
            edge: draft.kind === "shiftStart" ? "start" : "end",
            days,
            hours,
          }
    }
    default:
      return draft.kind satisfies never
  }
}

/**
 * The previews whose Apply got no answer (the call may still be running, or may
 * have been applied): kept for the page session so that closing and reopening
 * the dialog for the same objects resumes the same rows, token and key, never a
 * fresh preview that would apply a relative change (a percentage, a shift) a
 * second time. An answer of any kind ends it.
 */
const unansweredApplies = new Map<string, PreviewBulkChangeOutput>()

export const unansweredApplyKeyOf = (
  workspaceId: string,
  level: string,
  ids: readonly string[],
) => `${workspaceId}:${level}:${[...ids].sort().join(",")}`

export const unansweredApplyOf = (key: string) => unansweredApplies.get(key)

export const markApplyUnanswered = (
  key: string,
  preview: PreviewBulkChangeOutput,
) => {
  unansweredApplies.set(key, preview)
}

export const markApplyAnswered = (key: string) => {
  unansweredApplies.delete(key)
}
