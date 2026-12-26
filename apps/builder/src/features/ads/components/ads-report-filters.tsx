"use client"

import {
  DateRangePresetFilter,
  resolvePresetOption,
} from "@chatbotx.io/analytics-nextjs/components/date-range-preset-filter"
import { MultiSelect } from "@chatbotx.io/ui/components/ui/sersavan/multi-select"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import {
  type AdsEligibleChannelType,
  adsEligibleChannelTypes,
} from "@chatbotx.io/utils/channel"
import { useQueryClient } from "@tanstack/react-query"
import { useLocale, useTranslations } from "next-intl"
import { useId } from "react"
import { FilterSelect } from "@/components/filter-select"
import { MESSAGING_ADS_TOOL_CHANNEL_LABEL_KEY } from "@/features/ads-campaign/lib/tool-channels"
import { orpc } from "@/lib/orpc/query"
import type { AdsReportScope } from "../hooks/use-ads-report-scope"
import { adAccountItems } from "../lib/ad-account-items"
import { parseLocalDateKey, toLocalDateKey } from "../lib/ads-date-key"

const ALL_CHANNELS = "all"
/** Prefix of the select item that stands for every ad account of one currency. */
const ALL_ACCOUNTS_PREFIX = "all:"

const sortedKey = (ids: readonly string[]) => [...ids].sort().join(",")

/** Inbox multi-select of the chosen channel; empty = every inbox. Disabled until a channel is chosen. */
function AdsInboxFilter({ scope }: { scope: AdsReportScope }) {
  const t = useTranslations()
  const { channel, inboxIds, inboxOptions, setInboxes } = scope
  const hintId = useId()
  const options = inboxOptions
    .filter((option) => option.channel === channel)
    .map((option) => ({ value: option.id, label: option.name }))
    .sort((a, b) => a.label.localeCompare(b.label))

  return (
    <div className="w-full sm:w-56" data-testid="ads-inbox-filter">
      {channel ? null : (
        <span className="sr-only" id={hintId}>
          {t("ads.analytics.inboxFilter.chooseChannel")}
        </span>
      )}
      <MultiSelect
        aria-describedby={channel ? undefined : hintId}
        aria-label={t("ads.analytics.inboxFilter.label")}
        // No extra padding: a picked inbox keeps the height of the filters beside it.
        className="py-0"
        defaultValue={inboxIds}
        disabled={!channel || options.length === 0}
        labels={{
          moreSelected: (count) =>
            t("ads.analytics.inboxFilter.more", { count }),
          selectAll: () => t("analytics.filters.allInboxes"),
          searchPlaceholder: t("analytics.filters.searchPlaceholder"),
          searchAriaLabel: t("ads.analytics.inboxFilter.label"),
          empty: t("analytics.filters.empty"),
          clear: t("analytics.filters.clear"),
          close: t("analytics.filters.close"),
          optionsAriaLabel: t("analytics.filters.options"),
          clearAllAriaLabel: () => t("analytics.filters.clear"),
          removeAriaLabel: (label: string) =>
            `${t("analytics.filters.remove")} ${label}`,
        }}
        // One inbox shows its name; several show their number, names would not fit.
        maxCount={inboxIds.length > 1 ? 0 : 1}
        onValueChange={(picked) => {
          // The control also reports a value equal to the current one (a reset).
          if (sortedKey(picked) !== sortedKey(inboxIds)) {
            setInboxes(picked)
          }
        }}
        options={options}
        placeholder={t("analytics.filters.allInboxes")}
        singleLine
      />
    </div>
  )
}

/** Date range, ad account (one, or all of a currency), channel and inboxes at the end of the row, after the notes and when the data was last read. */
export function AdsReportFilters({
  dataAsOf,
  reportCurrency,
  scope,
  workspaceCreatedAt,
}: {
  dataAsOf: number | null
  /** The currency of the ready report: shown as selected when All ad accounts has no currency in the URL. */
  reportCurrency: string | null
  scope: AdsReportScope
  /** Floors the "Lifetime" preset at workspace birth and resolves its label. */
  workspaceCreatedAt: Date
}) {
  const t = useTranslations()
  const locale = useLocale()
  const queryClient = useQueryClient()
  const {
    accounts,
    adAccountId,
    channel,
    droppedInboxCount,
    params,
    range,
    rangeClamped,
    setScope,
  } = scope
  const channelItems: {
    value: AdsEligibleChannelType | typeof ALL_CHANNELS
    label: string
  }[] = [
    {
      value: ALL_CHANNELS,
      label: t("ads.analytics.channelFilter.allChannels"),
    },
    ...adsEligibleChannelTypes.options.map((value) => ({
      value,
      label: t(MESSAGING_ADS_TOOL_CHANNEL_LABEL_KEY[value]),
    })),
  ]
  const accountList = accounts.data?.data ?? []
  const currencies = [
    ...new Set(accountList.map((account) => account.currency)),
  ].sort()
  const allAccountItems =
    !scope.hasOnlyAccount && accountList.length > 0
      ? currencies.map((currency) => ({
          value: `${ALL_ACCOUNTS_PREFIX}${currency}`,
          label: t("ads.analytics.adAccountFilter.allAccounts", { currency }),
        }))
      : []
  const accountItems = [...allAccountItems, ...adAccountItems(accountList)]
  const allAccountsCurrency =
    params.currency ??
    (currencies.length === 1 ? currencies[0] : reportCurrency)
  // A link to a currency no account has left shows the placeholder, not the raw item value.
  const selectedAccount =
    adAccountId ??
    allAccountItems.find(
      ({ value }) => value === `${ALL_ACCOUNTS_PREFIX}${allAccountsCurrency}`,
    )?.value ??
    ""
  const pickAccount = (value: string) => {
    if (!value.startsWith(ALL_ACCOUNTS_PREFIX)) {
      setScope({ adAccountId: value, currency: null })
      return
    }
    setScope({
      adAccountId: null,
      currency:
        currencies.length > 1 ? value.slice(ALL_ACCOUNTS_PREFIX.length) : null,
    })
  }
  const rangeDates = {
    from: parseLocalDateKey(range.from),
    to: parseLocalDateKey(range.to),
  }

  return (
    <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
      {droppedInboxCount > 0 ? (
        <p className="text-muted-foreground text-sm" role="status">
          {t("ads.analytics.inboxFilter.dropped", { count: droppedInboxCount })}
        </p>
      ) : null}
      {rangeClamped ? (
        <p className="text-muted-foreground text-sm" role="status">
          {t("ads.overview.rangeClamped")}
        </p>
      ) : null}
      {dataAsOf === null ? null : (
        <p className="text-muted-foreground text-sm">
          {t("ads.overview.lastUpdated", {
            time: new Intl.DateTimeFormat(locale, {
              timeStyle: "short",
            }).format(dataAsOf),
          })}
        </p>
      )}
      <div className="ms-auto flex flex-wrap items-end justify-end gap-2">
        <DateRangePresetFilter
          defaultPreset={resolvePresetOption(rangeDates, workspaceCreatedAt)}
          initialFrom={rangeDates.from.getTime()}
          initialTo={rangeDates.to.getTime()}
          key={`${range.from}_${range.to}`}
          onChange={(next) =>
            setScope({
              from: toLocalDateKey(next.from),
              to: toLocalDateKey(next.to),
            })
          }
          onRefresh={() =>
            queryClient.invalidateQueries({ queryKey: orpc.adsAPI.key() })
          }
          workspaceCreatedAt={workspaceCreatedAt}
        />
        {scope.withMetaAccounts && accounts.isPending ? (
          <Skeleton className="h-9 w-full sm:w-64" />
        ) : null}
        {scope.withMetaAccounts && !accounts.isPending ? (
          <FilterSelect
            className="w-full sm:w-auto sm:min-w-64 sm:max-w-96"
            disabled={accountItems.length === 0}
            label={t("ads.analytics.adAccountFilter.label")}
            onChange={pickAccount}
            options={accountItems}
            placeholder={t("ads.analytics.adAccountFilter.label")}
            size="default"
            value={selectedAccount}
          />
        ) : null}
        <FilterSelect
          className="w-full min-w-44 max-w-56 sm:w-auto"
          label={t("ads.analytics.channelFilter.label")}
          onChange={(value) =>
            // The inboxes belong to one channel: a new channel starts with none.
            setScope({
              channel: value === ALL_CHANNELS ? null : value,
              inboxIds: [],
            })
          }
          options={channelItems}
          size="default"
          value={channel ?? ALL_CHANNELS}
        />
        <AdsInboxFilter scope={scope} />
      </div>
    </div>
  )
}
