import type {
  ConversionEventImportReason,
  ImportStatus,
} from "@chatbotx.io/database/partials"

/** An import that has not ended: it still counts toward the limits and can be stopped. */
export const isImportActive = (status: ImportStatus): boolean =>
  status === "pending" || status === "processing"

type ReasonCounts = Partial<Record<ConversionEventImportReason, number>>

/** The reasons in the order the detail lists them: what was sent first, then why the rest was not. */
export const IMPORT_REASONS = [
  "matched",
  "offline",
  "duplicate",
  "expired",
  "identityNotFound",
  "orderNotFound",
  "invalid",
] as const satisfies readonly ConversionEventImportReason[]

const SENT_REASONS = [
  "matched",
  "offline",
] as const satisfies readonly ConversionEventImportReason[]
const FAILED_REASONS = [
  "invalid",
  "orderNotFound",
] as const satisfies readonly ConversionEventImportReason[]
const SKIPPED_REASONS = [
  "duplicate",
  "expired",
  "identityNotFound",
] as const satisfies readonly ConversionEventImportReason[]

const sum = (
  counts: ReasonCounts,
  reasons: readonly ConversionEventImportReason[],
): number => reasons.reduce((total, reason) => total + (counts[reason] ?? 0), 0)

/** Rows sent, rows left out for a reason that is not a mistake, and rows that could not be read as an event. */
export const importOutcome = (counts: ReasonCounts) => ({
  sent: sum(counts, SENT_REASONS),
  skipped: sum(counts, SKIPPED_REASONS),
  failed: sum(counts, FAILED_REASONS),
})

/** Whether the file's rows were counted by reason yet (a run counts them as it goes). */
export const hasReasonCounts = (counts: ReasonCounts): boolean =>
  IMPORT_REASONS.some((reason) => (counts[reason] ?? 0) > 0)
