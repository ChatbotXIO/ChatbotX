import { workspaceRepository } from "@chatbotx.io/database/repositories"
import type { IntegrationGoogleAdsModel } from "@chatbotx.io/database/types"
import {
  classifyGoogleAdsFailure,
  GOOGLE_ADS_CAMPAIGN_REPORT_LIMIT,
  type GoogleAdsAuthValue,
  type GoogleAdsCampaignReport,
  GoogleAdsException,
  hasRequiredScopes,
} from "@chatbotx.io/integration-google-ads"
import { AuthRefreshException, isTerminalAuthFailure } from "@chatbotx.io/sdk"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import { integrationGoogleAdsService } from "../integration-google-ads/service"
import { logger } from "../logger"
import { compareBySortValue, pageOf } from "./ad-performance-report-query"
import {
  BUILD_RATE_LIMITED,
  isBuildAllowed,
  type UnavailableFailure,
} from "./ad-performance-report-reads"
import { deliveryRatiosOf } from "./ad-performance-report-rows"
import type { AdPerformanceReportFailure } from "./ad-performance-report-schema"
import {
  type BuildOutcome,
  failed,
  SLOW_SOURCE_SNAPSHOT_FRESH_MS,
  type SnapshotMeta,
} from "./ad-performance-snapshot-store"
import {
  type CampaignPerformanceReport,
  type CampaignPerformanceReportInput,
  type CampaignRow,
  type CampaignSortKey,
  campaignPerformanceReportInputSchema,
  type ParsedCampaignPerformanceReportInput,
  type ReadyCampaignPerformanceReport,
} from "./campaign-performance-report-schema"
import {
  MAX_ADS_ANALYTICS_RANGE_DAYS,
  rangeDays,
  resolveTimezone,
} from "./date-range"
import { chargeGoogleReadQuota } from "./google-read-quota"
import { guardReport } from "./report-opening"
import { type ServedReport, serveCoalescedReport } from "./report-serve"

/** Bump when the snapshot's shape changes: old snapshots become unreachable. */
const FIELDS_VERSION = 1
const GOOGLE_THROTTLED_RETRY_SECONDS = 60 * 60
const MICROS_PER_UNIT = 1_000_000
const textEncoder = new TextEncoder()

type Totals = Pick<
  CampaignRow,
  "spend" | "impressions" | "clicks" | "ctr" | "cpc" | "cpm"
>

export type CampaignSnapshot = SnapshotMeta & {
  adAccount: ReadyCampaignPerformanceReport["adAccount"]
  rows: CampaignRow[]
}

type Failure = AdPerformanceReportFailure
type Outcome = BuildOutcome<CampaignSnapshot, Failure>

/** Spend and ratios from sums, in the units of the Meta report (`ctr` in percent, `cpm` per 1,000 impressions). */
function deliveryOf(sums: {
  spend: number
  impressions: number
  clicks: number
}): Totals {
  const { spend, impressions, clicks } = sums
  return {
    spend,
    impressions,
    clicks,
    ...deliveryRatiosOf(sums),
  }
}

const STATUS_BY_GOOGLE_STATUS: Readonly<Record<string, CampaignRow["status"]>> =
  { ENABLED: "active", PAUSED: "paused", REMOVED: "deleted" }

const totalsOfRows = (rows: readonly CampaignRow[]): Totals =>
  deliveryOf({
    spend: rows.reduce((sum, row) => sum + row.spend, 0),
    impressions: rows.reduce((sum, row) => sum + row.impressions, 0),
    clicks: rows.reduce((sum, row) => sum + row.clicks, 0),
  })

function rowsOf(
  report: GoogleAdsCampaignReport,
  currency: string,
): CampaignRow[] {
  return report.campaigns.map((campaign) => ({
    campaignId: campaign.id,
    campaignName: campaign.name,
    network: "google",
    status: STATUS_BY_GOOGLE_STATUS[campaign.status] ?? "unknown",
    providerStatus: campaign.status,
    currency,
    ...deliveryOf({
      spend: campaign.costMicros / MICROS_PER_UNIT,
      impressions: campaign.impressions,
      clicks: campaign.clicks,
    }),
  }))
}

/**
 * What a failed Google read means for the report, or undefined for an error
 * nobody planned for (the coalescer turns it into `unavailable`). Causes only
 * the platform admin can fix (developer token, Cloud project) are temporary
 * from the customer's side: logged, never shown as a reconnect.
 */
function failureOfGoogleRead(error: unknown): Failure | undefined {
  if (isTerminalAuthFailure(error)) {
    return { state: "reconnectRequired" }
  }
  // A refresh that ran out of transient retries: try again later, never a reconnect.
  if (error instanceof AuthRefreshException) {
    return { state: "unavailable", reason: "providerUnavailable" }
  }
  if (!(error instanceof GoogleAdsException)) {
    return
  }
  if (
    error.httpStatusCode === 429 ||
    error.apiStatus === "RESOURCE_EXHAUSTED"
  ) {
    return {
      state: "unavailable",
      reason: "appThrottled",
      retryAfterSeconds: GOOGLE_THROTTLED_RETRY_SECONDS,
    }
  }
  const cause = classifyGoogleAdsFailure(error)
  if (cause === "credentials_invalid" || cause === "scope_missing") {
    return { state: "reconnectRequired" }
  }
  if (cause === "permission_denied" || cause === "no_ads_account") {
    return { state: "adAccountNotFound" }
  }
  if (cause) {
    logger.warn({ cause }, "Google Ads campaign report cannot be read")
    return { state: "unavailable", reason: "providerUnavailable" }
  }
  return
}

async function buildSnapshot(
  input: CampaignSnapshotInput,
  integration: IntegrationGoogleAdsModel,
): Promise<Outcome> {
  if (!(await isBuildAllowed(input.workspaceId))) {
    return failed(BUILD_RATE_LIMITED)
  }
  const token = await integrationGoogleAdsService.resolveDeveloperToken(
    input.workspaceId,
  )
  if (token.kind === "credentialMissing") {
    logger.warn(
      { workspaceId: input.workspaceId },
      "Google Ads credential is missing for a campaign report",
    )
    return failed({ state: "unavailable", reason: "providerUnavailable" })
  }
  const quota = await chargeGoogleReadQuota({
    ...token,
    workspaceId: input.workspaceId,
  })
  if (!quota.allowed) {
    return failed({
      state: "unavailable",
      reason: "appThrottled",
      retryAfterSeconds: quota.retryAfterSeconds,
    })
  }
  let report: GoogleAdsCampaignReport
  try {
    report = await integrationGoogleAdsService.readCampaignReport({
      workspaceId: input.workspaceId,
      integration,
      developerToken: token.developerToken,
      range: { from: input.from, to: input.to },
    })
  } catch (err) {
    const failure = failureOfGoogleRead(err)
    if (!failure) {
      throw err
    }
    return failed(failure)
  }
  if (report.campaigns.length > GOOGLE_ADS_CAMPAIGN_REPORT_LIMIT) {
    return failed({ state: "tooLarge", reason: "tooManyAds" })
  }
  const currency = report.currencyCode ?? integration.currencyCode ?? ""
  const timezone = resolveTimezone(
    report.timeZone ?? (await workspaceTimezoneOf(input.workspaceId)),
  )
  const rows = rowsOf(report, currency)
  return {
    kind: "snapshot",
    snapshot: {
      id: crypto.randomUUID(),
      builtAt: Date.now(),
      bytes: textEncoder.encode(JSON.stringify(rows)).length,
      freshForMs: SLOW_SOURCE_SNAPSHOT_FRESH_MS,
      adAccount: {
        id: integration.customerId,
        name: integration.descriptiveName,
        currency,
        timezone,
      },
      rows,
    },
  }
}

async function workspaceTimezoneOf(workspaceId: string): Promise<string> {
  const [workspace] = await workspaceRepository.listTimezones([workspaceId])
  return workspace?.timezone ?? ""
}

const sortValueOf = (
  row: CampaignRow,
  key: CampaignSortKey,
): number | string | null =>
  key === "name" ? row.campaignName.toLowerCase() : row[key]

/** Search, sort and page run on the stored copy: they never reach its totals. */
function queryRows(
  rows: readonly CampaignRow[],
  input: ParsedCampaignPerformanceReportInput,
) {
  const needle = input.search?.toLowerCase()
  const matching = rows
    .filter(
      (row) =>
        !needle ||
        row.campaignName.toLowerCase().includes(needle) ||
        row.campaignId.includes(needle),
    )
    .sort((a, b) =>
      compareBySortValue(
        a,
        b,
        (row) => sortValueOf(row, input.sortBy),
        input.sortDirection,
        (row) => row.campaignId,
      ),
    )
  return pageOf(matching, input)
}

function toReady(
  snapshot: CampaignSnapshot,
  input: ParsedCampaignPerformanceReportInput,
  staleFailure: UnavailableFailure | undefined,
): ReadyCampaignPerformanceReport {
  const page = queryRows(snapshot.rows, input)
  return {
    state: "ready",
    snapshotId: snapshot.id,
    network: input.network,
    adAccount: snapshot.adAccount,
    totals: totalsOfRows(snapshot.rows),
    rows: page.rows,
    page: input.page,
    perPage: input.perPage,
    totalCount: page.totalCount,
    pageCount: page.pageCount,
    dataAsOf: snapshot.builtAt,
    isStale: staleFailure !== undefined,
    warnings: staleFailure
      ? [
          {
            code: staleFailure.reason,
            ...(staleFailure.retryAfterSeconds === undefined
              ? {}
              : { retryAfterSeconds: staleFailure.retryAfterSeconds }),
          },
        ]
      : [],
  }
}

/** What a campaign snapshot is keyed and built by. */
export type CampaignSnapshotInput = Pick<
  ParsedCampaignPerformanceReportInput,
  "workspaceId" | "network" | "from" | "to" | "snapshotId"
>

/**
 * The complete campaign snapshot of the workspace's connected account for the
 * range: one coalesced snapshot per account and range (fresh 60 minutes). A
 * temporary failure or the project's used-up daily read budget serves the last
 * snapshot as stale with the reason.
 */
export async function serveCampaignSnapshot(
  input: CampaignSnapshotInput,
): Promise<ServedReport<CampaignSnapshot>> {
  if (rangeDays(input.from, input.to) > MAX_ADS_ANALYTICS_RANGE_DAYS) {
    return { failure: { state: "tooLarge", reason: "rangeTooLong" } }
  }
  const setup = await integrationGoogleAdsService.getSetup(input.workspaceId)
  if (!setup) {
    return { failure: { state: "notConnected" } }
  }
  if (
    setup.readiness === "needs_reauth" ||
    !hasRequiredScopes(setup.integration.auth as GoogleAdsAuthValue)
  ) {
    return { failure: { state: "reconnectRequired" } }
  }
  const keyHash = await sha256Hex(
    JSON.stringify([
      "campaign",
      input.workspaceId,
      input.network,
      setup.integration.customerId,
      input.from,
      input.to,
      FIELDS_VERSION,
    ]),
  )
  return await serveCoalescedReport<CampaignSnapshot>({
    workspaceId: input.workspaceId,
    keyHash,
    snapshotId: input.snapshotId,
    build: () => buildSnapshot(input, setup.integration),
  })
}

/**
 * The campaign table of the workspace's connected ad account: search, sort and
 * paging run on its snapshot ({@link serveCampaignSnapshot}).
 */
export function getCampaignPerformanceReport(
  raw: CampaignPerformanceReportInput,
): Promise<CampaignPerformanceReport> {
  const input = campaignPerformanceReportInputSchema.parse(raw)
  return guardReport<CampaignPerformanceReport>(input.workspaceId, async () => {
    const served = await serveCampaignSnapshot(input)
    return "failure" in served
      ? served.failure
      : toReady(served.snapshot, input, served.staleFailure)
  })
}
