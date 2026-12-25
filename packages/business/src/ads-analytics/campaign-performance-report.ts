import type { IntegrationGoogleAdsModel } from "@chatbotx.io/database/types"
import {
  GOOGLE_ADS_CAMPAIGN_REPORT_LIMIT,
  type GoogleAdsCampaignReport,
} from "@chatbotx.io/integration-google-ads"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import { integrationGoogleAdsService } from "../integration-google-ads/service"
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
import { googleMicrosToUnits, googleStatusOf } from "./google-network-rows"
import {
  chargedGoogleRead,
  googleReadTokenOf,
  googleReportingIntegrationOf,
  workspaceTimezoneOf,
} from "./google-reporting-access"
import { mutationGenerationOf } from "./mutation-generation"
import { guardReport } from "./report-opening"
import { type ServedReport, serveCoalescedReport } from "./report-serve"

/** Bump when the snapshot's shape changes: old snapshots become unreachable. */
const FIELDS_VERSION = 1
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
    status: googleStatusOf(campaign.status),
    providerStatus: campaign.status,
    currency,
    ...deliveryOf({
      spend: googleMicrosToUnits(campaign.costMicros),
      impressions: campaign.impressions,
      clicks: campaign.clicks,
    }),
  }))
}

async function buildSnapshot(
  input: CampaignSnapshotInput,
  integration: IntegrationGoogleAdsModel,
): Promise<Outcome> {
  if (!(await isBuildAllowed(input.workspaceId))) {
    return failed(BUILD_RATE_LIMITED)
  }
  const opened = await googleReadTokenOf(input.workspaceId)
  if ("failure" in opened) {
    return failed(opened.failure)
  }
  const { token } = opened
  const read = await chargedGoogleRead({
    workspaceId: input.workspaceId,
    token,
    read: () =>
      integrationGoogleAdsService.readCampaignReport({
        workspaceId: input.workspaceId,
        integration,
        developerToken: token.developerToken,
        range: { from: input.from, to: input.to },
      }),
  })
  if ("failure" in read) {
    return failed(read.failure)
  }
  const report = read.value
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
  const setup = await googleReportingIntegrationOf(input.workspaceId)
  if ("failure" in setup) {
    return setup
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
      // Our status writes replace it: no snapshot from before one is served.
      await mutationGenerationOf("google", setup.integration.customerId),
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
