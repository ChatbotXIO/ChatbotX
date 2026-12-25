import { buildAdsAttributedAds } from "../ads-attribution/attributed-ads"
import { getAdsTimeReport } from "../ads-attribution/time-report"
import { auditService } from "../audit/service"
import {
  type AdsReportExport,
  type AdsReportExportInput,
  type AdsReportExportQuery,
  adsReportExportInputSchema,
  attributedReportInputOf,
  MAX_ADS_EXPORT_BYTES,
  timeReportInputOf,
} from "./export-schema"
import {
  attributedReportCsv,
  localIsoTime,
  type ReportCsv,
  timeReportCsv,
} from "./report-csv"

type BuiltFile =
  | Extract<AdsReportExport, { state: "tooLarge" }>
  | (ReportCsv & {
      state: "ready"
      dataAsOf: string
      timezone: string
      range: { from: string; to: string }
    })

/** The Time tab's file: one read of `getAdsTimeReport`, the same function as the page. */
async function timeFile(
  input: AdsReportExportQuery & { workspaceId: string },
): Promise<BuiltFile> {
  const { bucket } = input
  if (bucket === undefined) {
    // The export schema refuses a time export without its bucket.
    throw new Error("A time report export needs a bucket")
  }
  const dataAsOf = new Date().toISOString()
  const report = await getAdsTimeReport({
    ...timeReportInputOf(input),
    bucket,
    workspaceId: input.workspaceId,
  })
  return {
    state: "ready",
    ...timeReportCsv(report, input, dataAsOf),
    dataAsOf,
    timezone: report.timezone,
    range: { from: input.from, to: input.to },
  }
}

/** The Ads tab's file: the report built once, every matching row (never assembled from pages). */
async function attributedFile(
  input: AdsReportExportQuery & { workspaceId: string },
): Promise<BuiltFile> {
  const report = await buildAdsAttributedAds({
    ...attributedReportInputOf(input),
    workspaceId: input.workspaceId,
  })
  if (report.state !== "ready") {
    return report
  }
  return {
    state: "ready",
    ...attributedReportCsv(report, input),
    dataAsOf: report.dataAsOf,
    timezone: report.timezone,
    range: report.effectiveRange,
  }
}

/** `ads-attributed-campaign-2026-12-01-2026-12-07.csv`: the tab, the level and the first and last local day. */
function fileNameOf(
  input: AdsReportExportQuery,
  file: Extract<BuiltFile, { state: "ready" }>,
): string {
  const day = (instant: string) =>
    localIsoTime(instant, file.timezone).slice(0, 10)
  // `to` is exclusive: the last day is the one before it.
  const lastDay = day(
    new Date(new Date(file.range.to).getTime() - 1).toISOString(),
  )
  const tab =
    input.tab === "time" ? "time" : `attributed-${input.level ?? "ad"}`
  return `ads-${tab}-${day(file.range.from)}-${lastDay}.csv`
}

/**
 * The CSV of an Ads report tab (`ads.exportReport`): the tab's report read
 * once with the same input as the page, the chosen columns in their order,
 * the totals and the report's notes. A file over the size limit is refused
 * whole, never cut. The export is audited without its contents.
 */
export async function exportAdsReport(
  raw: AdsReportExportInput,
  actor: { userId?: string } = {},
): Promise<AdsReportExport> {
  const input = adsReportExportInputSchema.parse(raw)
  const file =
    input.tab === "time" ? await timeFile(input) : await attributedFile(input)
  if (file.state !== "ready") {
    return file
  }
  if (new TextEncoder().encode(file.csv).byteLength > MAX_ADS_EXPORT_BYTES) {
    return { state: "tooLarge", reason: "fileTooLarge" }
  }
  const fileName = fileNameOf(input, file)
  await auditService.record({
    action: "export",
    detail: `exported the ads ${input.tab === "time" ? "time" : `${input.level ?? "ad"} attributed`} report (${file.rowCount} rows) as ${fileName}`,
    workspaceId: input.workspaceId,
    userId: actor.userId,
  })
  return {
    state: "ready",
    fileName,
    mimeType: "text/csv;charset=utf-8",
    csv: file.csv,
    rowCount: file.rowCount,
    dataAsOf: file.dataAsOf,
  }
}
