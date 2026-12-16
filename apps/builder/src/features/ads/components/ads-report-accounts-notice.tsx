"use client"

import type {
  AccountExclusionReason,
  ReadyAdPerformanceReport,
} from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { TriangleAlertIcon } from "lucide-react"
import { useTranslations } from "next-intl"

const EXCLUSION_REASON_KEYS = {
  accountThrottled: "ads.overview.accounts.reasons.throttled",
  appThrottled: "ads.overview.accounts.reasons.throttled",
  providerUnavailable: "ads.overview.accounts.reasons.providerUnavailable",
  reconnectRequired: "ads.overview.accounts.reasons.reconnectRequired",
  adAccountNotFound: "ads.overview.accounts.reasons.adAccountNotFound",
} as const satisfies Record<AccountExclusionReason, string>

/** The account coverage the per-ad report and the daily chart report share. */
type AccountCoverage = Pick<
  ReadyAdPerformanceReport,
  "accountsComplete" | "adAccounts"
>

const excludedIdsOf = (coverage: AccountCoverage): string =>
  (coverage.adAccounts ?? [])
    .filter((account) => !account.included)
    .map((account) => account.id)
    .sort()
    .join(",")

/** Two reports that leave out the same accounts say the same thing: one notice is enough. */
export const hasSameAccountCoverage = (
  a: AccountCoverage,
  b: AccountCoverage,
): boolean =>
  a.accountsComplete === b.accountsComplete &&
  excludedIdsOf(a) === excludedIdsOf(b)

/** What a report over several ad accounts leaves out: accounts that could not be read (with why) and an account list that may itself be incomplete. */
export function AdsReportAccountsNotice({
  report,
}: {
  report: AccountCoverage
}) {
  const t = useTranslations()
  const excluded = (report.adAccounts ?? []).filter(
    (account) => !account.included,
  )
  if (excluded.length === 0 && report.accountsComplete !== false) {
    return null
  }

  return (
    <>
      {excluded.length > 0 ? (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertDescription className="flex flex-col gap-1">
            <p>{t("ads.overview.accounts.excluded")}</p>
            <ul className="list-disc ps-5">
              {excluded.map((account) => (
                <li key={account.id}>
                  {account.name ?? account.id}
                  {account.reason
                    ? ` · ${t(EXCLUSION_REASON_KEYS[account.reason])}`
                    : ""}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      {report.accountsComplete === false ? (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertDescription>
            {t("ads.overview.accounts.incomplete")}
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  )
}
