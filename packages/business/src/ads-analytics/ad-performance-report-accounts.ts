import { mapWithConcurrency } from "@chatbotx.io/utils"
import {
  createReadScope,
  failureOf,
  type ReadFailure,
  type ReadResult,
  type ReadScope,
  TOO_MANY_ADS,
  type UnavailableFailure,
  warningOf,
} from "./ad-performance-report-reads"
import type {
  AccountExclusionReason,
  AdPerformanceReportFailure,
  ReportAdAccount,
  ReportWarning,
} from "./ad-performance-report-schema"
import { resolveTimezone } from "./date-range"
import type { AccountGroup } from "./report-account-scope"
import {
  createReportRequestScope,
  type ReportingAccount,
  type ReportingSources,
} from "./reporting-sources"

/** A partial report (an ad account was left out) is served as fresh only this long, so the next request tries the missing account again. */
export const PARTIAL_FRESH_MS = 60 * 1000

/** Ad accounts read at the same time: each read already runs several Graph calls. */
const AGGREGATE_ACCOUNT_CONCURRENCY = 3
/** Distinct ads over all the accounts of one report (the single-account row bound); more is `tooLarge`. */
export const MAX_AGGREGATE_ROWS = 10_000

/** The ads read so far over every account: reads stop once their union passes the bound, so memory stays bounded. */
export type AdIdBudget = {
  /** Adds the ids; false once the union is over the bound. */
  take: (ids: Iterable<string>) => boolean
  isExceeded: () => boolean
}

export function createAdIdBudget(limit: number): AdIdBudget {
  const taken = new Set<string>()
  let exceeded = false
  return {
    take: (ids) => {
      for (const id of ids) {
        taken.add(id)
        if (taken.size > limit) {
          exceeded = true
          return false
        }
      }
      return true
    },
    isExceeded: () => exceeded,
  }
}

/** An account whose data is left out of the sums. */
export type ExcludedAccount = {
  kind: "excluded"
  account: ReportingAccount
  reason: AccountExclusionReason
  read: ReadFailure
}

export type AccountOutcome<Part> =
  | { kind: "ok"; account: ReportingAccount; part: Part }
  | ExcludedAccount

function exclusionReasonOf(
  failure: AdPerformanceReportFailure,
): AccountExclusionReason | null {
  switch (failure.state) {
    case "reconnectRequired":
    case "adAccountNotFound":
      return failure.state
    case "unavailable":
      return failure.reason === "rateLimited"
        ? "providerUnavailable"
        : failure.reason
    default:
      // Too large (or nothing connected) is the whole report's answer, never one account left out.
      return null
  }
}

/** A throttle or provider failure: it may pass, so an older aggregate is served instead when there is one; unlike a reconnect or a missing account. */
export const isTransientExclusion = (
  reason: AccountExclusionReason,
): reason is Exclude<
  AccountExclusionReason,
  "reconnectRequired" | "adAccountNotFound"
> => reason !== "reconnectRequired" && reason !== "adAccountNotFound"

export type AccountReads<Part> =
  | { outcomes: AccountOutcome<Part>[] }
  | { failure: ReadFailure }

/**
 * Reads every account of the group (at most 3 at once), one `readPart` each
 * through its own throttle gates and caches. An account that cannot be read is
 * an `excluded` outcome; anything that makes the whole report unanswerable
 * (too many ads over the union, a part too large) is a `failure`.
 */
export async function readAccountParts<Part>(input: {
  workspaceId: string
  group: AccountGroup
  sources: ReportingSources
  readPart: (ctx: {
    scope: ReadScope
    budget: AdIdBudget
  }) => Promise<ReadResult<Part>>
}): Promise<AccountReads<Part>> {
  const { workspaceId, group, sources, readPart } = input
  const budget = createAdIdBudget(MAX_AGGREGATE_ROWS)
  const requestScope = createReportRequestScope()
  const settled = await mapWithConcurrency(
    group.accounts,
    AGGREGATE_ACCOUNT_CONCURRENCY,
    async (
      account,
    ): Promise<
      | AccountOutcome<Part>
      | { kind: "skipped" }
      | { kind: "failed"; read: ReadFailure }
    > => {
      if (budget.isExceeded()) {
        return { kind: "skipped" }
      }
      const scope = createReadScope(
        { workspaceId, adAccountId: account.id },
        sources,
        requestScope,
      )
      const read = await readPart({ scope, budget })
      if (read.status === "ok") {
        return { kind: "ok", account, part: read.value }
      }
      const failure = failureOf(read)
      const reason = exclusionReasonOf(failure)
      return reason
        ? { kind: "excluded", account, read, reason }
        : { kind: "failed", read }
    },
  )

  const outcomes: AccountOutcome<Part>[] = []
  for (const result of settled) {
    if (result.status === "rejected") {
      throw result.reason
    }
    const { value } = result
    if (value.kind === "failed") {
      return { failure: value.read }
    }
    if (value.kind !== "skipped") {
      outcomes.push(value)
    }
  }
  return budget.isExceeded() ? { failure: TOO_MANY_ADS } : { outcomes }
}

export const excludedOf = <Part>(
  outcomes: AccountOutcome<Part>[],
): ExcludedAccount[] =>
  outcomes.filter((outcome) => outcome.kind === "excluded")

const UNUSABLE_RANK: Record<AccountExclusionReason, number> = {
  accountThrottled: 0,
  appThrottled: 0,
  providerUnavailable: 0,
  reconnectRequired: 1,
  adAccountNotFound: 2,
}

/** The read that answers a report none of whose accounts could be read: a temporary failure first, then a reconnect, then a missing account. */
export function unusableReadOf(excluded: ExcludedAccount[]): ReadFailure {
  const [first] = [...excluded].sort(
    (a, b) => UNUSABLE_RANK[a.reason] - UNUSABLE_RANK[b.reason],
  )
  return first?.read ?? TOO_MANY_ADS
}

/** Every account of the group and whether its data is in the sums. */
export function adAccountsOf<Part>(
  group: AccountGroup,
  outcomes: AccountOutcome<Part>[],
): ReportAdAccount[] {
  const excludedById = new Map(
    excludedOf(outcomes).map((outcome) => [outcome.account.id, outcome]),
  )
  return group.accounts.map((account) => {
    const excluded = excludedById.get(account.id)
    return {
      id: account.id,
      name: account.name,
      currency: account.currency,
      timezone: resolveTimezone(account.timezone),
      included: excluded === undefined,
      ...(excluded ? { reason: excluded.reason } : {}),
    }
  })
}

/** An account was left out, or the account list itself was incomplete: not the whole picture. */
export const isPartialReport = (report: {
  accountsComplete?: false
  adAccounts?: ReportAdAccount[]
}): boolean =>
  report.accountsComplete === false ||
  (report.adAccounts?.some((account) => !account.included) ?? false)

/** The warning of the failure a stale snapshot is served with, plus what the sources imply: a partial report is `providerUnavailable` (unless already said), a source that needs a reconnect says so. */
export function withCoverageWarnings(
  staleFailure: UnavailableFailure | undefined,
  report: { isPartial: boolean; sources: ReportingSources },
): ReportWarning[] {
  const warnings = staleFailure ? [warningOf(staleFailure)] : []
  return [
    ...warnings,
    ...(report.isPartial &&
    !warnings.some((warning) => warning.code === "providerUnavailable")
      ? [{ code: "providerUnavailable" } as const]
      : []),
    ...(report.sources.sources.some(
      (source) => source.health === "reconnectRequired",
    )
      ? [{ code: "someSourcesNeedReconnect" } as const]
      : []),
  ]
}
