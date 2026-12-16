"use client"

import type {
  AdPerformanceReportInput,
  ReadyAdPerformanceReport,
} from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import { useQuery } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"
import { useRetargetDialogState } from "../components/ads-retarget-dialog"
import {
  type AdsReportBlock,
  canOfferRetarget,
  hasConversationsFallback,
  reportOf,
  resolveReportOutcome,
  retryReportQuery,
} from "../lib/report-outcome"
import { resolveScopeTimezone } from "../lib/report-timezone"
import {
  type AdsInboxOption,
  type AdsReportScope,
  useAdsReportScope,
} from "./use-ads-report-scope"

/** What makes a different report; sorting, paging, searching and filtering the table keep the same one. */
const reportScopeKey = (input: AdPerformanceReportInput): string =>
  JSON.stringify([
    input.workspaceId,
    input.adAccountId,
    input.currency,
    input.inboxIds,
    input.from,
    input.to,
    input.conversationChannel,
  ])

/** The input of the query a previous result came from (oRPC keys are `[path, { input, type }]`). */
const inputOfQueryKey = (
  queryKey: readonly unknown[],
): AdPerformanceReportInput | undefined =>
  (queryKey[1] as { input?: AdPerformanceReportInput } | undefined)?.input

/**
 * What the Overview and Ad Performance pages derive the same way: the URL
 * scope, the report and its outcome, the timezone the days are read in, and
 * whether Retarget is offered. `tableInput` adds the table's own params to the
 * report input (the Overview reads page 1 of one row, only for the totals).
 */
export function useAdsReportPage({
  canManage,
  emptyBlockOf,
  inboxOptions,
  tableInput = () => ({ page: 1, perPage: 1 }),
  workspaceId,
  workspaceTimezone,
}: {
  canManage: boolean
  /** The block of a ready report that has no ads to show, if it should be a message instead. */
  emptyBlockOf: (
    report: ReadyAdPerformanceReport,
    scope: AdsReportScope,
  ) => AdsReportBlock | null
  inboxOptions: readonly AdsInboxOption[]
  tableInput?: (scope: AdsReportScope) => Partial<AdPerformanceReportInput>
  workspaceId: string
  /** The timezone the reads take days in when no report or ad account names one. */
  workspaceTimezone: string
}) {
  const scope = useAdsReportScope(workspaceId, inboxOptions)
  const {
    accounts,
    adAccountId,
    channel,
    currency,
    explicitAdAccount,
    inboxIds,
    inboxSelectionEmpty,
    range,
    reportEnabled,
  } = scope
  const [retarget, setRetarget] = useRetargetDialogState({
    channel,
    inboxIds,
    selectionEmpty: inboxSelectionEmpty,
  })
  const baseInput = {
    workspaceId,
    adAccountId,
    currency,
    inboxIds: inboxIds.length > 0 ? inboxIds : undefined,
    ...range,
    conversationChannel: channel,
  }
  const reportInput: AdPerformanceReportInput = {
    ...baseInput,
    ...tableInput(scope),
  }
  const report = useQuery(
    orpc.adsAPI.getAdPerformanceReport.queryOptions({
      input: reportInput,
      enabled: reportEnabled,
      retry: retryReportQuery,
      // The table stays while only its own params change; a new account,
      // currency, range, channel or inbox set is a different report.
      placeholderData: (previous, previousQuery) => {
        const previousInput = previousQuery
          ? inputOfQueryKey(previousQuery.queryKey)
          : undefined
        return previousInput &&
          reportScopeKey(previousInput) === reportScopeKey(reportInput)
          ? previous
          : undefined
      },
    }),
  )
  const outcome = resolveReportOutcome({
    accounts,
    report,
    inboxSelectionEmpty,
    adAccountExplicit: explicitAdAccount,
    emptyBlockOf: (candidate) => emptyBlockOf(candidate, scope),
  })
  const ready = reportOf(outcome)

  return {
    baseInput,
    canManage,
    canRetarget:
      canManage &&
      canOfferRetarget(outcome, accounts.data, inboxSelectionEmpty),
    outcome,
    ready,
    report,
    retarget,
    scope,
    setRetarget,
    showConversationsFallback: hasConversationsFallback(
      outcome,
      inboxSelectionEmpty,
    ),
    timezone: resolveScopeTimezone(
      ready,
      accounts.data,
      { adAccountId, currency },
      workspaceTimezone,
    ),
    workspaceId,
  }
}

export type AdsReportPage = ReturnType<typeof useAdsReportPage>
