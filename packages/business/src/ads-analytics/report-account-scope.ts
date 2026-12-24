import { workspaceRepository } from "@chatbotx.io/database/repositories"
import {
  type AdPerformanceReportFailure,
  defaultCurrencyOf,
} from "./ad-performance-report-schema"
import { resolveTimezone } from "./date-range"
import type { ReportingAccount, ReportingSources } from "./reporting-sources"

/** More ad accounts than this in one currency is `tooLarge`, never "the first 50 called all". */
export const MAX_AGGREGATE_ACCOUNTS = 50

/** The ad accounts one report is over, all in one currency. */
export type AccountGroup = {
  currency: string
  /** Sorted by id; at least two unless discovery was incomplete (then even one stays an aggregate). */
  accounts: ReportingAccount[]
  /** False when a source's account list failed or was cut short: an account of the currency may be missing from `accounts`. */
  accountsComplete: boolean
  /** The accounts' shared timezone, else the workspace's: the zone conversations are bucketed and ranges are cut in. */
  timezone: string
}

export type ReportAccountScope =
  | { kind: "account"; adAccountId: string }
  | ({ kind: "currency" } & AccountGroup)

/** The account part of a snapshot / daily cache key: the single account, or the currency with exactly the accounts and zone summed. */
export const accountScopeKeyOf = (scope: ReportAccountScope): string[] =>
  scope.kind === "account"
    ? ["account", scope.adAccountId]
    : [
        "currency",
        scope.currency,
        scope.timezone,
        scope.accountsComplete ? "complete" : "incomplete",
        ...scope.accounts.map((account) => account.id),
      ]

/** Sorted, unique currencies of the accounts (`extra` for an explicitly requested account the list may not carry). */
export const availableCurrenciesOf = (
  accounts: readonly Pick<ReportingAccount, "currency">[],
  ...extra: string[]
): string[] =>
  [
    ...new Set([...accounts.map((account) => account.currency), ...extra]),
  ].sort()

/** Why there is no account to report on at all (sources exist, none lists an account: a healthy connection whose user has no ad account is not found, not unconnected). */
const noAccountsFailure = (
  sources: ReportingSources,
): AdPerformanceReportFailure => {
  if (
    sources.sources.every((source) => source.health === "reconnectRequired")
  ) {
    return { state: "reconnectRequired" }
  }
  return sources.accountsComplete
    ? { state: "adAccountNotFound" }
    : { state: "unavailable", reason: "providerUnavailable" }
}

async function groupTimezoneOf(
  workspaceId: string,
  accounts: ReportingAccount[],
): Promise<string> {
  const zones = new Set(
    accounts.map((account) => resolveTimezone(account.timezone)),
  )
  const [shared] = zones
  if (shared && zones.size === 1) {
    return shared
  }
  const [workspace] = await workspaceRepository.listTimezones([workspaceId])
  return resolveTimezone(workspace?.timezone ?? "")
}

/**
 * What a report is over. An explicit account is that account (reachable or not
 * is the read's answer, as before). Without one: every account of one currency
 * (`currency`, else the currency with the most accounts). No Meta call: the
 * accounts, currencies and timezones come from the reporting sources. A group
 * of exactly one account is that account, so it shares its single-account
 * snapshot and keeps its reach, unless the account discovery was incomplete
 * (then more accounts may exist: it stays an aggregate).
 */
export async function resolveReportAccountScope(
  input: { workspaceId: string; adAccountId?: string; currency?: string },
  sources: ReportingSources,
): Promise<
  { scope: ReportAccountScope } | { failure: AdPerformanceReportFailure }
> {
  if (input.adAccountId) {
    // An account outside the workspace's selection is not one of its accounts.
    if (
      sources.selectedAccountIds &&
      !sources.selectedAccountIds.has(input.adAccountId)
    ) {
      return { failure: { state: "adAccountNotFound" } }
    }
    return { scope: { kind: "account", adAccountId: input.adAccountId } }
  }
  // `sources.accounts` is already one entry per account id.
  const byCurrency = Map.groupBy(
    sources.accounts,
    (account) => account.currency,
  )
  if (byCurrency.size === 0) {
    return { failure: noAccountsFailure(sources) }
  }
  const currency = input.currency ?? defaultCurrencyOf(sources.accounts)
  const group = byCurrency.get(currency)
  if (!group) {
    // With a source's list missing, the currency may belong to an account we could not list: temporary, not "not found".
    return {
      failure: sources.accountsComplete
        ? { state: "adAccountNotFound" }
        : { state: "unavailable", reason: "providerUnavailable" },
    }
  }
  if (group.length > MAX_AGGREGATE_ACCOUNTS) {
    return { failure: { state: "tooLarge", reason: "tooManyAds" } }
  }
  const accounts = [...group].sort((a, b) => (a.id < b.id ? -1 : 1))
  const [only] = accounts
  if (only && accounts.length === 1 && sources.accountsComplete) {
    return { scope: { kind: "account", adAccountId: only.id } }
  }
  return {
    scope: {
      kind: "currency",
      currency,
      accounts,
      accountsComplete: sources.accountsComplete,
      timezone: await groupTimezoneOf(input.workspaceId, accounts),
    },
  }
}
