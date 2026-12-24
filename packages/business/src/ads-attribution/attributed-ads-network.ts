import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"
import { serveAdReportSnapshot } from "../ads-analytics/ad-performance-report"
import type {
  Snapshot,
  SnapshotRow,
} from "../ads-analytics/ad-performance-report-rows"
import {
  type AdPerformanceReportFailure,
  defaultCurrencyOf,
  type ParsedReportRangeInput,
} from "../ads-analytics/ad-performance-report-schema"
import { serveCampaignSnapshot } from "../ads-analytics/campaign-performance-report"
import type { CampaignRow } from "../ads-analytics/campaign-performance-report-schema"
import {
  availableCurrenciesOf,
  resolveReportAccountScope,
} from "../ads-analytics/report-account-scope"
import { openReportSources } from "../ads-analytics/report-opening"
import type { ServedReport } from "../ads-analytics/report-serve"
import type { ReportingSources } from "../ads-analytics/reporting-sources"
import { ConversionsRequestError } from "../conversions/errors"
import { logger } from "../logger"
import type { AttributedAdsNetworkCoverage } from "./attributed-ads-schema"
import type { WholeLocalDays } from "./time-buckets"

/** A Meta ad of the shared ad report snapshot, in its account's currency. */
export type MetaAdRow = SnapshotRow & { currency: string }

/** The networks' own rows for the report: Meta per ad, Google per campaign. */
export type NetworkData = {
  /** Meta ads of every account of the workspace, each in its account's currency. */
  metaAds: MetaAdRow[]
  googleCampaigns: CampaignRow[]
  coverage: AttributedAdsNetworkCoverage[]
}

type Coverage = AttributedAdsNetworkCoverage
type Reason = NonNullable<Coverage["reason"]>

const NO_DATA = {
  dataLevel: null,
  timezone: null,
  dataAsOf: null,
  isStale: false,
} as const

const UNAVAILABLE: AdPerformanceReportFailure = {
  state: "unavailable",
  reason: "providerUnavailable",
}

const reasonOf = (
  failure: Exclude<AdPerformanceReportFailure, { state: "notConnected" }>,
): Reason => {
  switch (failure.state) {
    case "reconnectRequired":
    case "adAccountNotFound":
      return failure.state
    case "tooLarge":
      // A range over the network's limit cannot happen here (it is checked first).
      return failure.reason === "rangeTooLong" ? "tooMuchData" : failure.reason
    case "unavailable":
      return failure.reason
    default:
      return failure satisfies never
  }
}

/** A network that answered with a failure: our numbers stay, the network's are left out with the reason. */
const failedCoverage = (
  network: ContactActivityAdProvider,
  failure: AdPerformanceReportFailure,
): Coverage => {
  if (failure.state === "notConnected") {
    return { network, state: "notConnected", ...NO_DATA }
  }
  return {
    network,
    state: "unavailable",
    reason: reasonOf(failure),
    ...(failure.state === "unavailable" &&
    failure.retryAfterSeconds !== undefined
      ? { retryAfterSeconds: failure.retryAfterSeconds }
      : {}),
    ...NO_DATA,
  }
}

const servedCoverage = (
  network: ContactActivityAdProvider,
  served: Extract<ServedReport<{ builtAt: number }>, { snapshot: unknown }>,
  details: { dataLevel: Coverage["dataLevel"]; timezone: string },
): Coverage => ({
  network,
  state: "connected",
  dataLevel: details.dataLevel,
  timezone: details.timezone,
  dataAsOf: new Date(served.snapshot.builtAt).toISOString(),
  isStale: served.staleFailure !== undefined,
  ...(served.staleFailure?.retryAfterSeconds === undefined
    ? {}
    : { retryAfterSeconds: served.staleFailure.retryAfterSeconds }),
})

/**
 * What an error of a network read means for that network: a range it no
 * longer keeps is `rangeTooOld`, anything else (logged) is `unavailable`.
 */
function coverageOfError(
  network: ContactActivityAdProvider,
  workspaceId: string,
  err: unknown,
): Coverage {
  if (err instanceof ConversionsRequestError && err.key === "rangeTooOld") {
    return { network, state: "unavailable", reason: "rangeTooOld", ...NO_DATA }
  }
  logger.error(
    { err, workspaceId, network },
    "Ads network data for the attributed ads report failed",
  )
  return failedCoverage(network, UNAVAILABLE)
}

/**
 * Any error of a network read is that network's `unavailable`, never the
 * report's: our own numbers do not depend on it.
 */
async function readSafely<T>(
  network: ContactActivityAdProvider,
  workspaceId: string,
  read: () => Promise<{ value: T; coverage: Coverage }>,
  empty: T,
): Promise<{ value: T; coverage: Coverage }> {
  try {
    return await read()
  } catch (err) {
    return {
      value: empty,
      coverage: coverageOfError(network, workspaceId, err),
    }
  }
}

/** The Meta ad accounts of one currency, as read for the report. */
type MetaGroupRead =
  | {
      kind: "served"
      currency: string
      served: Extract<ServedReport<Snapshot>, { snapshot: unknown }>
    }
  /** `coverage` is what Meta's would be had no group been read. */
  | { kind: "failed"; coverage: Coverage; accounts: number }

/**
 * One currency group through the shared ad report snapshot (its gates, cache
 * and rate limit). Every failure, a group over the account limit or a thrown
 * read included, leaves just this group's accounts out.
 */
async function readMetaGroup(
  input: ParsedReportRangeInput & { currency: string },
  sources: ReportingSources,
  accounts: number,
): Promise<MetaGroupRead> {
  try {
    const resolved = await resolveReportAccountScope(input, sources)
    if ("failure" in resolved) {
      return {
        kind: "failed",
        coverage: failedCoverage("meta", resolved.failure),
        accounts,
      }
    }
    const served = await serveAdReportSnapshot(input, {
      sources,
      accountScope: resolved.scope,
    })
    if ("failure" in served) {
      return {
        kind: "failed",
        coverage: failedCoverage("meta", served.failure),
        accounts,
      }
    }
    return { kind: "served", currency: served.snapshot.currency, served }
  } catch (err) {
    return {
      kind: "failed",
      coverage: coverageOfError("meta", input.workspaceId, err),
      accounts,
    }
  }
}

const excludedAccountsOf = (snapshot: Snapshot): number =>
  snapshot.adAccounts?.filter((account) => !account.included).length ?? 0

const firstExclusionReason = (snapshot: Snapshot): Reason | undefined =>
  snapshot.adAccounts?.find((account) => !account.included)?.reason

/**
 * Why a connection that could not list its ad accounts may hide some: an
 * expired or invalid one needs a reconnect, a failed list is temporary.
 * Undefined when every connection listed its accounts.
 */
function sourcesReasonOf(sources: ReportingSources): Reason | undefined {
  const health = new Set(sources.sources.map((source) => source.health))
  if (health.has("reconnectRequired")) {
    return "reconnectRequired"
  }
  if (health.has("temporarilyUnavailable") || !sources.accountsComplete) {
    return "providerUnavailable"
  }
  return
}

/**
 * Meta's coverage over every currency group: `connected` when every account
 * of every group is in and every connection listed its accounts, `partial`
 * (with the known missing accounts, 0 when only a connection's list is
 * missing) otherwise, the first group's failure when none could be read.
 */
function metaCoverageOf(
  groups: MetaGroupRead[],
  sources: ReportingSources,
): Coverage {
  const served = groups.filter((group) => group.kind === "served")
  const failed = groups.filter((group) => group.kind === "failed")
  const [first] = served
  if (!first) {
    return failed[0]?.coverage ?? failedCoverage("meta", UNAVAILABLE)
  }
  const snapshots = served.map((group) => group.served.snapshot)
  const excludedAccountCount =
    failed.reduce((sum, group) => sum + group.accounts, 0) +
    snapshots.reduce((sum, snapshot) => sum + excludedAccountsOf(snapshot), 0)
  const sourcesReason = sourcesReasonOf(sources)
  const isPartial =
    excludedAccountCount > 0 ||
    sourcesReason !== undefined ||
    snapshots.some((snapshot) => snapshot.accountsComplete === false)
  const staleRetries = served.flatMap(
    (group) => group.served.staleFailure?.retryAfterSeconds ?? [],
  )
  const reason: Reason =
    failed.map((group) => group.coverage.reason).find(Boolean) ??
    snapshots.map(firstExclusionReason).find(Boolean) ??
    sourcesReason ??
    "providerUnavailable"
  return {
    network: "meta",
    ...(isPartial
      ? { state: "partial", reason, excludedAccountCount }
      : { state: "connected" }),
    dataLevel: "ad",
    timezone: first.served.snapshot.timezone,
    dataAsOf: new Date(
      Math.min(...snapshots.map((snapshot) => snapshot.builtAt)),
    ).toISOString(),
    isStale: served.some((group) => group.served.staleFailure !== undefined),
    ...(staleRetries.length > 0
      ? { retryAfterSeconds: Math.max(...staleRetries) }
      : {}),
  }
}

/**
 * Every Meta ad of the workspace's accounts: the sources are resolved once,
 * then each currency group (the default one first) is resolved and read on
 * its own through the shared ad report snapshot (its own counts are not
 * used); each row keeps its group's currency.
 */
async function readMeta(
  workspaceId: string,
  days: WholeLocalDays,
): Promise<{ value: MetaAdRow[]; coverage: Coverage }> {
  // No inbox or channel: the network's delivery is always the whole ad's.
  const input = {
    workspaceId,
    network: "meta" as const,
    from: days.firstDay,
    to: days.lastDay,
  }
  const opened = await openReportSources(input)
  if ("failure" in opened) {
    return { value: [], coverage: failedCoverage("meta", opened.failure) }
  }
  const { sources } = opened
  if (sources.accounts.length === 0) {
    // No account to group: the scope resolution says why (reconnect, not found, unavailable).
    const resolved = await resolveReportAccountScope(input, sources)
    return {
      value: [],
      coverage: failedCoverage(
        "meta",
        "failure" in resolved ? resolved.failure : UNAVAILABLE,
      ),
    }
  }
  const byCurrency = Map.groupBy(
    sources.accounts,
    (account) => account.currency,
  )
  const defaultCurrency = defaultCurrencyOf(sources.accounts)
  const currencies = [
    defaultCurrency,
    ...availableCurrenciesOf(sources.accounts).filter(
      (currency) => currency !== defaultCurrency,
    ),
  ]
  const groups = await Promise.all(
    currencies.map((currency) =>
      readMetaGroup(
        { ...input, currency },
        sources,
        byCurrency.get(currency)?.length ?? 0,
      ),
    ),
  )
  return {
    value: groups.flatMap((group) =>
      group.kind === "served"
        ? group.served.snapshot.rows.map((row) => ({
            ...row,
            currency: group.currency,
          }))
        : [],
    ),
    coverage: metaCoverageOf(groups, sources),
  }
}

/** Every Google campaign of the workspace's connected account, from the shared campaign snapshot. */
async function readGoogle(
  workspaceId: string,
  days: WholeLocalDays,
): Promise<{ value: CampaignRow[]; coverage: Coverage }> {
  const served = await serveCampaignSnapshot({
    workspaceId,
    network: "google",
    from: days.firstDay,
    to: days.lastDay,
  })
  if ("failure" in served) {
    return { value: [], coverage: failedCoverage("google", served.failure) }
  }
  return {
    value: served.snapshot.rows,
    coverage: servedCoverage("google", served, {
      dataLevel: "campaign",
      timezone: served.snapshot.adAccount.timezone,
    }),
  }
}

/** TikTok has no reporting read yet. */
const TIKTOK_COVERAGE: Coverage = {
  network: "tiktok",
  state: "unavailable",
  reason: "notSupported",
  ...NO_DATA,
}

/**
 * The networks' rows for the report's whole days (read in each ad account's
 * own timezone), through the existing snapshots, gates and caches. Runs
 * outside any database transaction; only `network` is read when it is set.
 */
export async function readNetworkData(input: {
  workspaceId: string
  days: WholeLocalDays
  network: ContactActivityAdProvider | undefined
}): Promise<NetworkData> {
  const wants = (network: ContactActivityAdProvider): boolean =>
    input.network === undefined || input.network === network
  const [meta, google] = await Promise.all([
    wants("meta")
      ? readSafely(
          "meta",
          input.workspaceId,
          () => readMeta(input.workspaceId, input.days),
          [],
        )
      : null,
    wants("google")
      ? readSafely(
          "google",
          input.workspaceId,
          () => readGoogle(input.workspaceId, input.days),
          [],
        )
      : null,
  ])
  return {
    metaAds: meta?.value ?? [],
    googleCampaigns: google?.value ?? [],
    coverage: [
      ...(meta ? [meta.coverage] : []),
      ...(google ? [google.coverage] : []),
      ...(wants("tiktok") ? [TIKTOK_COVERAGE] : []),
    ],
  }
}
