import {
  NO_END_TIME,
  NO_SPEND_CAP,
} from "@chatbotx.io/business/ads-entity-management/entity-change-schema"
import type { AdsChangeItem } from "@chatbotx.io/business/ads-entity-management/schema"
import { ENTITY_CHANGE_CODE_KEYS } from "./ads-entity-change"

/** The fields a history row or filter names, as the person reads them (a budget's two kinds are one). */
export const HISTORY_FIELD_KEYS = {
  status: "ads.history.field.status",
  name: "ads.history.field.name",
  budget: "ads.history.field.budget",
  spendCap: "ads.history.field.spendCap",
  startTime: "ads.history.field.startTime",
  endTime: "ads.history.field.endTime",
  bidAmount: "ads.history.field.bidAmount",
} as const

export type HistoryField = keyof typeof HISTORY_FIELD_KEYS

/** The label key of a stored field (`dailyBudget` and `lifetimeBudget` are the daily and the lifetime budget). */
export function historyFieldKeyOf(field: string): string {
  switch (field) {
    case "dailyBudget":
      return "ads.history.field.dailyBudget"
    case "lifetimeBudget":
      return "ads.history.field.lifetimeBudget"
    case "budget":
      return HISTORY_FIELD_KEYS.budget
    // Not filters (the history filter lists the fields a value changes): a delete or a copy has no value to show.
    case "delete":
      return "ads.history.field.delete"
    case "duplicate":
      return "ads.history.field.duplicate"
    default:
      return (
        (HISTORY_FIELD_KEYS as Record<string, string>)[field] ??
        "ads.history.field.other"
      )
  }
}

/** Refusals that were about a number at that moment (a wait, a limit, an amount the network does not allow): history cannot repeat the number, so it says so in general. */
const LIMIT_CODES: readonly string[] = [
  "tooSoon",
  "throttled",
  "belowSpendFloor",
  "invalidAmount",
]

/** How a result reads: one word each, never a vendor code. */
export type HistoryOutcome =
  | { kind: "applied" }
  | { kind: "accepted"; effectiveAt: string | null }
  | { kind: "checking" }
  | { kind: "unconfirmed" }
  | { kind: "rejected"; reasonKey: string }

const NOTE_KEYS = {
  alreadyAtTarget: "ads.history.note.alreadyAtTarget",
  recovered: "ads.history.note.found",
  unattributed: "ads.history.note.found",
} as const satisfies Record<string, string>

/** The stored fields of an operation that has no value to show (a delete, a copy). */
export const isValuelessField = (field: string): boolean =>
  field === "delete" || field === "duplicate"

/** The state of a row in customer words. `unknown` with a pending send is still being checked; any other `unknown` is final and says so. */
export function historyOutcomeOf(
  change: Pick<AdsChangeItem, "state" | "code" | "effectiveAt">,
): HistoryOutcome {
  switch (change.state) {
    case "applied":
      return { kind: "applied" }
    case "accepted":
      return { kind: "accepted", effectiveAt: change.effectiveAt }
    case "unknown":
      return change.code === "sendAttempted"
        ? { kind: "checking" }
        : { kind: "unconfirmed" }
    case "rejected":
      return {
        kind: "rejected",
        reasonKey: LIMIT_CODES.includes(change.code ?? "")
          ? "ads.history.reason.limit"
          : ((ENTITY_CHANGE_CODE_KEYS as Record<string, string>)[
              change.code ?? ""
            ] ?? "ads.entityChange.code.providerRejected"),
      }
    default:
      return change.state satisfies never
  }
}

/** The extra note under an applied row that was not simply our change landing, or null. */
export function historyNoteKeyOf(code: string | null): string | null {
  return (NOTE_KEYS as Record<string, string | undefined>)[code ?? ""] ?? null
}

const ACTIVE_WORDS = ["active", "enable"]
const PAUSED_WORDS = ["paus", "disable"]

/** A status value of any network (`ACTIVE`, `ENABLED`, `paused`) as the status word, or null when it is not a plain on/off. */
export function statusWordOf(value: string): "active" | "paused" | null {
  const text = value.toLowerCase()
  if (ACTIVE_WORDS.some((word) => text.startsWith(word))) {
    return "active"
  }
  return PAUSED_WORDS.some((word) => text.startsWith(word)) ? "paused" : null
}

export type HistoryValueKind = "text" | "money" | "time" | "status" | "none"

/** What kind of value a stored field holds, and whether this one means "none" (no cap, no end). */
export function historyValueKindOf(
  field: string,
  value: string | null,
): HistoryValueKind {
  if (
    value === null ||
    (field === "endTime" && value === NO_END_TIME) ||
    (field === "spendCap" && value === NO_SPEND_CAP)
  ) {
    return "none"
  }
  switch (field) {
    case "name":
      return "text"
    case "status":
      return "status"
    case "startTime":
    case "endTime":
      return "time"
    default:
      return "money"
  }
}
