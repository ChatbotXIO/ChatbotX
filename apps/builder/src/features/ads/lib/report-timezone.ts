import {
  defaultCurrencyOf,
  type ReadyAdPerformanceReport,
} from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import type { ReportingAdAccounts } from "@chatbotx.io/business/ads-analytics/reporting-schema"

/**
 * The timezone the page's reads take days in: the ready report's own (the
 * server resolved it: the account's, the summed accounts' shared one, else the
 * workspace's). Before there is one, the chosen account's, or the one every
 * account of the currency in use shares (the chosen currency, else the
 * server's default one), else the workspace's (the server's own last
 * fallback). Never the browser's: the same range must name the same days for
 * everyone.
 */
export function resolveScopeTimezone(
  report: ReadyAdPerformanceReport | null,
  accounts: ReportingAdAccounts | undefined,
  scope: { adAccountId?: string; currency?: string },
  workspaceTimezone: string,
): string {
  if (report) {
    return report.timezone
  }
  const all = accounts?.data ?? []
  const currency = scope.currency ?? defaultCurrencyOf(all)
  const zones = new Set(
    all
      .filter((account) =>
        scope.adAccountId
          ? account.id === scope.adAccountId
          : account.currency === currency,
      )
      .map((account) => account.timezone),
  )
  const [shared] = zones
  return zones.size === 1 && shared ? shared : workspaceTimezone
}
