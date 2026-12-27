"use client"

import type { FacebookAdsReturnTarget } from "@/features/ads-connect/lib/return-target"
import type { AdsReportPage } from "../hooks/use-ads-report-page"
import { updatedAtOf } from "../lib/updated-at"
import { lastDaysRange } from "../schema/ads-overview-search-params"
import { AdsReportAccountsNotice } from "./ads-report-accounts-notice"
import { AdsReportFilters } from "./ads-report-filters"
import { AdsReportStatePanel } from "./ads-report-state-panel"
import { AdsReportWarnings } from "./ads-report-warnings"
import { RetargetAudienceDialog } from "./ads-retarget-dialog"

const LAST_7_DAYS = 7

/**
 * What both report pages show above their content: the filters, the message of
 * a blocked report (with `children`, the page's fallback, below it), the
 * report's warnings and notices, and the Retarget dialog.
 */
export function AdsReportPageTop({
  children,
  page,
  returnTo,
  workspaceCreatedAt,
}: {
  children?: React.ReactNode
  page: AdsReportPage
  /** The page a connect or reconnect returns to. */
  returnTo: FacebookAdsReturnTarget
  workspaceCreatedAt: Date
}) {
  const {
    canManage,
    outcome,
    ready,
    retarget,
    scope,
    setRetarget,
    timezone,
    workspaceId,
  } = page
  const { adAccountId, channel, range, selectedInboxes, setInboxes, setScope } =
    scope

  return (
    <>
      <AdsReportFilters
        dataAsOf={ready ? updatedAtOf(ready) : null}
        reportCurrency={ready?.currency ?? null}
        scope={scope}
        workspaceCreatedAt={workspaceCreatedAt}
      />
      {outcome.kind === "blocked" ? (
        <AdsReportStatePanel
          allAccounts={!adAccountId}
          canManage={canManage}
          clearFilters={() => setInboxes([])}
          outcome={outcome}
          returnTo={returnTo}
          showLast7Days={() => setScope(lastDaysRange(LAST_7_DAYS))}
          workspaceId={workspaceId}
        />
      ) : null}
      {children}
      {ready ? (
        <AdsReportWarnings
          canManage={canManage}
          report={ready}
          returnTo={returnTo}
          workspaceId={workspaceId}
        />
      ) : null}
      {ready ? <AdsReportAccountsNotice report={ready} /> : null}
      {canManage ? (
        <RetargetAudienceDialog
          channel={channel}
          dialog={retarget}
          inboxes={selectedInboxes}
          onOpenChange={(open) => {
            if (!open) {
              setRetarget(null)
            }
          }}
          range={range}
          timezone={timezone}
          workspaceId={workspaceId}
        />
      ) : null}
    </>
  )
}
