import { z } from "zod"
import { intelligenceOutcome } from "./conversation-intelligence"
import { intelligenceSentiment } from "./customer-issue"

/** A six-digit hex colour, as the Customize colour picker writes it. */
export const reportLayoutHex = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .describe("Six-digit hex colour, for example #1E88E5")
/** Chart colour overrides; a missing key uses the built-in colour. */
export const reportLayoutColors = z.strictObject({
  outcomes: z
    .partialRecord(intelligenceOutcome, reportLayoutHex)
    .describe("Colour per conversation outcome"),
  sentiments: z
    .partialRecord(intelligenceSentiment, reportLayoutHex)
    .describe("Colour per customer sentiment"),
})
export type ReportLayoutColors = z.infer<typeof reportLayoutColors>
export const emptyReportLayoutColors: ReportLayoutColors = {
  outcomes: {},
  sentiments: {},
}

/** Every report card: id, tab, unit and basis, in default display order. */
export const intelligenceReportCatalog = [
  ["O1", "outcomes", "count", "period"],
  ["O2", "outcomes", "percent", "period"],
  ["O3", "outcomes", "count", "period"],
  ["O4", "outcomes", "hours", "period"],
  ["O5", "outcomes", "percent", "series"],
  ["O6", "outcomes", "count", "breakdown"],
  ["O7", "outcomes", "count", "breakdown"],
  ["I1", "issues", "count", "current"],
  ["I2", "issues", "count", "current"],
  ["I3", "issues", "count", "current"],
  ["I4", "issues", "count", "current"],
  ["I5", "issues", "count", "period"],
  ["I6", "issues", "count", "period"],
  ["I7", "issues", "count", "series"],
  ["I8", "issues", "count", "current"],
  ["I9", "issues", "count", "current"],
  ["C1", "commitments", "count", "period"],
  ["C2", "commitments", "count", "period"],
  ["C3", "commitments", "count", "current"],
  ["C4", "commitments", "count", "current"],
  ["C5", "commitments", "count", "series"],
  ["C6", "commitments", "count", "current"],
  // Hidden by default; added through Customize.
  ["C7", "commitments", "count", "current"],
  ["C8", "commitments", "count", "current"],
  ["B1", "business", "count", "breakdown"],
  ["B2", "business", "count", "series"],
  ["B3", "business", "count", "breakdown"],
  ["B4", "business", "count", "period"],
] as const
export type IntelligenceReportId = (typeof intelligenceReportCatalog)[number][0]
export const intelligenceReportIds = intelligenceReportCatalog.map(
  ([id]) => id,
) as [IntelligenceReportId, ...IntelligenceReportId[]]
/** Cards a workspace sees only after adding them in Customize. */
export const defaultHiddenReports: IntelligenceReportId[] = ["C7", "C8"]
