"use client"

import {
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { AdsCampaignsScope } from "../hooks/use-ads-campaigns-scope"
import { STICKY_FIRST } from "./ads-report-table-parts"

type SortKey = AdsCampaignsScope["params"]["sort"]

/** Columns the server sorts by; the others are shown only. An ad has no budget or schedule, so those two only sort campaigns and ad sets. */
const COLUMNS = [
  { id: "name", labelKey: "ads.campaigns.column.name", sort: "name" },
  { id: "status", labelKey: "ads.campaigns.column.status", sort: "status" },
  {
    id: "budget",
    labelKey: "ads.campaigns.column.budget",
    sort: "dailyBudget",
  },
  { id: "spendCap", labelKey: "ads.campaigns.column.spendCap", sort: null },
  {
    id: "schedule",
    labelKey: "ads.campaigns.column.schedule",
    sort: "startAt",
  },
  { id: "bid", labelKey: "ads.campaigns.column.bid", sort: null },
  { id: "review", labelKey: "ads.campaigns.column.review", sort: null },
  {
    id: "lastSynced",
    labelKey: "ads.campaigns.column.lastSynced",
    sort: "lastSyncedAt",
  },
] as const satisfies readonly {
  id: string
  labelKey: string
  sort: SortKey | null
}[]

const ARIA_SORT = { asc: "ascending", desc: "descending" } as const
const SORT_ICON = { asc: ArrowUpIcon, desc: ArrowDownIcon } as const

/** The table's header: a sortable title is a button that sorts the whole list on the server. */
export function AdsCampaignsTableHead({ scope }: { scope: AdsCampaignsScope }) {
  const t = useTranslations()
  const { params } = scope
  return (
    <TableHeader>
      <TableRow>
        {COLUMNS.filter(
          (column) =>
            column.id === "name" ||
            scope.visibleColumns.some((shown) => shown === column.id),
        ).map((column) => {
          const sortKey = column.sort
          const sortable =
            sortKey !== null &&
            (params.level !== "ad" ||
              (sortKey !== "dailyBudget" && sortKey !== "startAt"))
          const active = sortable && params.sort === sortKey
          const Icon = active ? SORT_ICON[params.dir] : ArrowUpDownIcon
          return (
            <TableHead
              aria-sort={active ? ARIA_SORT[params.dir] : undefined}
              className={cn(
                "whitespace-nowrap",
                column.id === "name" && cn(STICKY_FIRST, "pl-4"),
              )}
              key={column.id}
              scope="col"
            >
              {sortable ? (
                <button
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={() => scope.sortBy(sortKey)}
                  type="button"
                >
                  {t(column.labelKey)}
                  <Icon
                    aria-hidden="true"
                    className={cn("size-3.5 shrink-0", !active && "opacity-40")}
                  />
                </button>
              ) : (
                t(column.labelKey)
              )}
            </TableHead>
          )
        })}
      </TableRow>
    </TableHeader>
  )
}
