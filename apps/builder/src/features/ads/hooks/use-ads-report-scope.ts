"use client"

import type { AnalyticsFilterOption } from "@chatbotx.io/business/inbox/schema"
import {
  type AdsEligibleChannelType,
  adsEligibleChannelTypes,
} from "@chatbotx.io/utils/channel"
import { useQuery } from "@tanstack/react-query"
import { useQueryStates } from "nuqs"
import { orpc } from "@/lib/orpc/query"
import {
  adsPageParsers,
  resolveAdsRange,
} from "../schema/ads-overview-search-params"

/** One inbox the Inbox filter can pick; the page loads them server-side (ads-eligible channels only). */
export type AdsInboxOption = Pick<
  AnalyticsFilterOption,
  "id" | "name" | "channel"
> & {
  /** The channel integration its conversations are counted by. */
  integrationId: string
}

const isEligibleChannel = (
  channel: string,
): channel is AdsEligibleChannelType =>
  adsEligibleChannelTypes.safeParse(channel).success

/**
 * The inboxes in the URL that can be used: known, of one channel (the chosen
 * one, else the first known inbox's) and connected. The rest are dropped, never
 * widened into "all"; the view tells the user how many.
 */
function resolveInboxScope(
  options: readonly AdsInboxOption[],
  urlChannel: AdsEligibleChannelType | null,
  urlInboxIds: readonly string[],
) {
  const urlIds = [...new Set(urlInboxIds)]
  const known = options.filter((option) => urlIds.includes(option.id))
  const channel =
    urlChannel ??
    known.map((option) => option.channel).find(isEligibleChannel) ??
    undefined
  const usable = known.filter((option) => option.channel === channel)
  return {
    channel,
    inboxes: usable,
    inboxIds: usable.map((option) => option.id),
    integrationIds: usable.map((option) => option.integrationId),
    droppedInboxCount: urlIds.length - usable.length,
    /** The URL named inboxes and none is usable: a selection that matches nothing, never "every inbox". */
    selectionEmpty: urlIds.length > 0 && usable.length === 0,
  }
}

/**
 * The URL state shared by Overview and Ads (range, ad account, currency,
 * channel, inboxes, table params) and the ad accounts the workspace can read.
 * The URL is the only source of truth: nothing is mirrored into component
 * state. No `adAccountId` means All ad accounts (one currency); a workspace
 * with a single account always reports that account.
 */
export function useAdsReportScope(
  workspaceId: string,
  inboxOptions: readonly AdsInboxOption[],
  /** False on a page without Meta (the tenant hides it): no Meta account list, no account filter. */
  { withMetaAccounts = true }: { withMetaAccounts?: boolean } = {},
) {
  const [params, setParams] = useQueryStates(adsPageParsers, {
    clearOnDefault: true,
  })
  const accounts = useQuery(
    orpc.adsAPI.listReportingAdAccounts.queryOptions({
      input: { workspaceId },
      enabled: withMetaAccounts,
    }),
  )
  const { clamped: rangeClamped, ...range } = resolveAdsRange(params)
  const accountList = accounts.data?.data ?? []
  // With one account the list may still be incomplete: more could exist, so
  // only a complete list lets the single account stand in for "all".
  // A saved `?currency=` the account does not have is not a request for it:
  // the server answers that (no such currency), never silently another one.
  const onlyAccount =
    accountList.length === 1 &&
    accounts.data?.complete &&
    (params.currency === null || params.currency === accountList[0]?.currency)
      ? accountList[0]
      : undefined
  const adAccountId = withMetaAccounts
    ? (params.adAccountId ?? onlyAccount?.id)
    : undefined
  const inboxScope = resolveInboxScope(
    inboxOptions,
    params.channel,
    params.inboxIds,
  )

  return {
    params,
    setParams,
    accounts,
    /** False on a page without Meta: the Meta account list and filter are left out. */
    withMetaAccounts,
    /** Undefined = All ad accounts. */
    adAccountId,
    /** Sent only with All ad accounts; undefined lets the server pick its default currency. */
    currency: adAccountId ? undefined : (params.currency ?? undefined),
    /** True when the workspace has exactly one ad account and its list is complete: no "All" choice then. */
    hasOnlyAccount: onlyAccount !== undefined,
    /** The URL names the ad account: the server reads it directly, so its report does not wait for the account list. */
    explicitAdAccount: withMetaAccounts && params.adAccountId !== null,
    /** All ad accounts waits for the account list; neither runs for an inbox selection that matches nothing. */
    reportEnabled:
      withMetaAccounts &&
      (params.adAccountId !== null || accountList.length > 0) &&
      !inboxScope.selectionEmpty,
    /** The inboxes in the URL are all unusable: show the reset state, request nothing. */
    inboxSelectionEmpty: inboxScope.selectionEmpty,
    /** Sets the inboxes and writes the channel shown, so a channel that was only derived from them survives. */
    setInboxes: (ids: string[]) =>
      setParams({
        inboxIds: ids,
        channel: inboxScope.channel ?? null,
        page: 1,
        snapshotId: null,
      }),
    range,
    rangeClamped,
    channel: inboxScope.channel,
    /** Usable inboxes only (empty = every inbox of the channel). */
    inboxIds: inboxScope.inboxIds,
    /** The usable inboxes themselves: the actions (Retarget, broadcast, CSV) never act on anything broader. */
    selectedInboxes: inboxScope.inboxes,
    /** Integrations of the usable inboxes (undefined without any), for cards that count by integration. */
    integrationIds:
      inboxScope.integrationIds.length > 0
        ? inboxScope.integrationIds
        : undefined,
    droppedInboxCount: inboxScope.droppedInboxCount,
    inboxOptions,
    /** Changing the account, range, channel or inboxes starts a new report: back to page 1, no old snapshot. */
    setScope: (
      scope: Partial<
        Pick<
          typeof params,
          "from" | "to" | "adAccountId" | "currency" | "channel" | "inboxIds"
        >
      >,
    ) => setParams({ ...scope, page: 1, snapshotId: null }),
  }
}

export type AdsReportScope = ReturnType<typeof useAdsReportScope>
