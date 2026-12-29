"use client"

import type {
  CampaignTreeColumn,
  CampaignTreeRow,
} from "@chatbotx.io/business/ads-campaign-tree/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { TableCell, TableRow } from "@chatbotx.io/ui/components/ui/table"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useInfiniteQuery } from "@tanstack/react-query"
import { ChevronRightIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { type ReactNode, useState } from "react"
import { orpc } from "@/lib/orpc/query"
import { childLevelOf, childTotalOf } from "../lib/ads-campaigns-cells"
import { entityEditsOf } from "../lib/ads-entity-change"
import { levelNounKey } from "../lib/ads-level-noun"
import { isWorthExplaining } from "../lib/ads-not-running-view"
import {
  CampaignBidCell,
  CampaignBudgetCell,
  CampaignReviewCell,
  CampaignScheduleCell,
  CampaignSpendCapCell,
  CampaignStatusCell,
  CampaignSyncedCell,
} from "./ads-campaigns-cells"
import { AdsEntityRename } from "./ads-entity-rename"
import { AdsEntityRowActions } from "./ads-entity-row-actions"
import { NetworkBadge } from "./ads-network-badge"
import { AdsNotRunningDialog } from "./ads-not-running-dialog"
import { STICKY_FIRST } from "./ads-report-table-parts"

/** Rows an opened row loads at a time. */
const CHILDREN_PAGE_SIZE = 50
const INDENT = ["pl-4", "pl-10", "pl-16"] as const

/** The name cell: the opener (when the row has something inside), the network, the name and where it sits. */
function NameCell({
  canManage,
  depth,
  isOpen,
  onToggle,
  row,
  workspaceId,
}: {
  canManage: boolean
  depth: number
  isOpen: boolean
  onToggle: () => void
  row: CampaignTreeRow
  workspaceId: string
}) {
  const t = useTranslations()
  const name = row.name ?? row.key
  const inside = childTotalOf(row)
  const edits = entityEditsOf(row, canManage)
  const nameText = (
    <span className="min-w-0 truncate font-medium" title={name}>
      {name}
    </span>
  )
  return (
    <TableCell
      className={cn(
        STICKY_FIRST,
        "w-56 min-w-56 max-w-56 group-hover/row:bg-muted sm:w-72 sm:min-w-64 sm:max-w-72",
        INDENT[depth] ?? INDENT[2],
      )}
    >
      <div className="flex min-w-0 items-start gap-2">
        {inside > 0 ? (
          <Button
            aria-expanded={isOpen}
            aria-label={t(
              isOpen
                ? "ads.campaigns.row.collapse"
                : "ads.campaigns.row.expand",
              { name },
            )}
            className="size-6 shrink-0"
            onClick={onToggle}
            size="icon"
            type="button"
            variant="ghost"
          >
            <ChevronRightIcon
              aria-hidden="true"
              className={cn(
                "size-4 transition-transform",
                isOpen && "rotate-90",
              )}
            />
          </Button>
        ) : (
          <span aria-hidden="true" className="size-6 shrink-0" />
        )}
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <NetworkBadge network={row.network} />
            {edits.rename ? (
              <AdsEntityRename row={row} workspaceId={workspaceId}>
                {nameText}
              </AdsEntityRename>
            ) : (
              nameText
            )}
          </span>
          <span className="truncate text-muted-foreground text-xs">
            {row.account.name ?? row.account.adAccountId}
            {row.account.lifecycle === "accessLost"
              ? ` · ${t("ads.campaigns.row.accessLost")}`
              : ""}
          </span>
          {row.childCounts && inside > 0 ? (
            <span className="text-muted-foreground text-xs">
              {row.level === "campaign"
                ? t("ads.campaigns.row.insideCampaign", {
                    adSets: row.childCounts.adSets,
                    adSetNoun: t(levelNounKey("adSet", row.network), {
                      count: row.childCounts.adSets,
                    }),
                    ads: row.childCounts.ads,
                    adNoun: t(levelNounKey("ad", row.network), {
                      count: row.childCounts.ads,
                    }),
                  })
                : t("ads.campaigns.row.insideAdSet", {
                    ads: row.childCounts.ads,
                    adNoun: t(levelNounKey("ad", row.network), {
                      count: row.childCounts.ads,
                    }),
                  })}
            </span>
          ) : null}
        </div>
        <span className="ms-auto shrink-0">
          <AdsEntityRowActions
            bid={edits.bid}
            budget={edits.budget}
            canDelete={edits.delete}
            duplicate={edits.duplicate}
            endTime={edits.endTime}
            row={row}
            spendCap={edits.spendCap}
            startTime={edits.startTime}
            workspaceId={workspaceId}
          />
        </span>
      </div>
    </TableCell>
  )
}

/** The cell of each column the tab can hide, in table order; the name cell is always first. */
const COLUMN_CELLS = {
  status: { cell: CampaignStatusCell, wrap: true },
  budget: { cell: CampaignBudgetCell, wrap: false },
  spendCap: { cell: CampaignSpendCapCell, wrap: false },
  schedule: { cell: CampaignScheduleCell, wrap: false },
  bid: { cell: CampaignBidCell, wrap: false },
  review: { cell: CampaignReviewCell, wrap: true },
  lastSynced: { cell: CampaignSyncedCell, wrap: true },
} as const satisfies Record<
  CampaignTreeColumn,
  { cell: (props: { row: CampaignTreeRow }) => ReactNode; wrap: boolean }
>
/** The entry under the status of a row that is not delivering: it opens the reasons, read from our copy. */
function WhyNotRunning({
  row,
  workspaceId,
}: {
  row: CampaignTreeRow
  workspaceId: string
}) {
  const t = useTranslations()
  const [isOpen, setOpen] = useState(false)
  if (!isWorthExplaining(row, new Date())) {
    return null
  }
  return (
    <>
      <Button
        aria-label={t("ads.notRunning.triggerAria", {
          name: row.name ?? row.key,
        })}
        className="h-6 px-1 text-xs"
        data-testid="why-not-running"
        onClick={() => setOpen(true)}
        size="sm"
        type="button"
        variant="link"
      >
        {t("ads.notRunning.trigger")}
      </Button>
      {isOpen ? (
        <AdsNotRunningDialog
          onOpenChange={setOpen}
          row={row}
          workspaceId={workspaceId}
        />
      ) : null}
    </>
  )
}

/** One row of the tree and, once opened, the rows inside it. */
export function CampaignTreeRows({
  canManage,
  columns,
  depth,
  row,
  workspaceId,
}: {
  canManage: boolean
  columns: readonly CampaignTreeColumn[]
  depth: number
  row: CampaignTreeRow
  workspaceId: string
}) {
  const [isOpen, setOpen] = useState(false)
  return (
    <>
      <TableRow
        className="group/row"
        data-level={row.level}
        data-presence={row.presence}
        data-testid="campaign-row"
      >
        <NameCell
          canManage={canManage}
          depth={depth}
          isOpen={isOpen}
          onToggle={() => setOpen((open) => !open)}
          row={row}
          workspaceId={workspaceId}
        />
        {columns.map((column) => {
          const { cell: Cell, wrap } = COLUMN_CELLS[column]
          return (
            <TableCell
              className={wrap ? undefined : "whitespace-nowrap"}
              key={column}
            >
              <Cell row={row} />
              {column === "status" ? (
                <WhyNotRunning row={row} workspaceId={workspaceId} />
              ) : null}
            </TableCell>
          )
        })}
      </TableRow>
      {isOpen ? (
        <ChildRows
          canManage={canManage}
          columns={columns}
          depth={depth + 1}
          parent={row}
          workspaceId={workspaceId}
        />
      ) : null}
    </>
  )
}

/**
 * What is inside an opened row: its own list, a page at a time ("Show more"),
 * not narrowed by the page's filters (everything the network has not reported
 * deleted, so the count under the name is what opens).
 */
function ChildRows({
  canManage,
  columns,
  depth,
  parent,
  workspaceId,
}: {
  canManage: boolean
  columns: readonly CampaignTreeColumn[]
  depth: number
  parent: CampaignTreeRow
  workspaceId: string
}) {
  const t = useTranslations()
  const level = childLevelOf(parent.level)
  const query = useInfiniteQuery({
    ...orpc.adsAPI.listCampaignTree.infiniteOptions({
      input: (page: number) => ({
        workspaceId,
        // `level` is never null here: an ad has no opener.
        level: level ?? "ad",
        parentId: parent.id,
        status: "any" as const,
        presence: "notDeleted" as const,
        sort: "name" as const,
        direction: "asc" as const,
        page,
        perPage: CHILDREN_PAGE_SIZE,
      }),
      initialPageParam: 1,
      getNextPageParam: (last) =>
        last.page * last.perPage < last.total ? last.page + 1 : undefined,
    }),
    retry: 1,
  })
  if (query.isError) {
    return (
      <TableRow>
        <TableCell colSpan={columns.length + 1}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm">
              {t("ads.campaigns.row.childrenError")}
            </span>
            <Button
              onClick={() => query.refetch()}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("ads.time.error.retry")}
            </Button>
          </div>
        </TableCell>
      </TableRow>
    )
  }
  if (!query.data) {
    return (
      <TableRow aria-busy="true" data-testid="campaign-children-skeleton">
        <TableCell colSpan={columns.length + 1}>
          <Skeleton className="h-8 w-full" />
        </TableCell>
      </TableRow>
    )
  }
  const rows = query.data.pages.flatMap((page) => page.rows)
  const total = query.data.pages.at(-1)?.total ?? 0
  return (
    <>
      {rows.map((child) => (
        <CampaignTreeRows
          canManage={canManage}
          columns={columns}
          depth={depth}
          key={child.id}
          row={child}
          workspaceId={workspaceId}
        />
      ))}
      {query.hasNextPage ? (
        <TableRow>
          <TableCell
            className={INDENT[depth] ?? INDENT[2]}
            colSpan={columns.length + 1}
          >
            <Button
              disabled={query.isFetchingNextPage}
              onClick={() => query.fetchNextPage()}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("ads.campaigns.row.showMore", {
                shown: rows.length,
                total,
                noun: t(levelNounKey(level ?? "ad", parent.network), {
                  count: total,
                }),
              })}
            </Button>
          </TableCell>
        </TableRow>
      ) : null}
    </>
  )
}
