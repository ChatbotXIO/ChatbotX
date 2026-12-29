"use client"

import type { CampaignTreeRow } from "@chatbotx.io/business/ads-campaign-tree/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import { EllipsisIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import type { AmountKind } from "../lib/ads-entity-change"
import { AdsBreakdownSheet } from "./ads-breakdown-sheet"
import { AdsChangeHistorySheet } from "./ads-change-history-sheet"
import { AdsEntityAmountDialog } from "./ads-entity-amount-dialog"
import { AdsEntityDeleteDialog } from "./ads-entity-delete-dialog"
import { AdsEntityDuplicateDialog } from "./ads-entity-duplicate-dialog"
import {
  AdsEntityScheduleDialog,
  type ScheduleEdge,
} from "./ads-entity-schedule-dialog"
import { useAdsHistoryViewer } from "./ads-history-viewer"

type Open =
  | { kind: AmountKind }
  | { kind: "schedule"; edge: ScheduleEdge }
  | { kind: "history" }
  | { kind: "breakdown" }
  | { kind: "duplicate" }
  | { kind: "delete" }

/**
 * The "..." menu of a campaign tree row: the changes its object allows
 * (budget where it is held, the campaign's spend cap, an ad set's start, end
 * and bid) and its history. Each opens its own dialog or sheet; nothing is
 * sent from the menu.
 */
export function AdsEntityRowActions({
  bid,
  budget,
  canDelete,
  duplicate,
  endTime,
  row,
  spendCap,
  startTime,
  workspaceId,
}: {
  bid: boolean
  budget: boolean
  canDelete: boolean
  duplicate: boolean
  endTime: boolean
  row: CampaignTreeRow
  spendCap: boolean
  startTime: boolean
  workspaceId: string
}) {
  const t = useTranslations()
  const [open, setOpen] = useState<Open | null>(null)
  const name = row.name ?? row.key
  // `canSeeActors` is the workspace superAdmin flag, the member level that may delete.
  const { canSeeActors, me } = useAdsHistoryViewer()
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={t("ads.performance.rowActions.menuAria", { name })}
              size="icon"
              variant="ghost"
            />
          }
        >
          <EllipsisIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-max">
          {budget ? (
            <DropdownMenuItem onClick={() => setOpen({ kind: "budget" })}>
              {t("ads.entityChange.menu.budget")}
            </DropdownMenuItem>
          ) : null}
          {spendCap ? (
            <DropdownMenuItem onClick={() => setOpen({ kind: "spendCap" })}>
              {t("ads.entityChange.menu.spendCap")}
            </DropdownMenuItem>
          ) : null}
          {bid ? (
            <DropdownMenuItem onClick={() => setOpen({ kind: "bid" })}>
              {t("ads.entityChange.menu.bid")}
            </DropdownMenuItem>
          ) : null}
          {startTime ? (
            <DropdownMenuItem
              onClick={() => setOpen({ kind: "schedule", edge: "start" })}
            >
              {t("ads.entityChange.menu.startTime")}
            </DropdownMenuItem>
          ) : null}
          {endTime ? (
            <DropdownMenuItem
              onClick={() => setOpen({ kind: "schedule", edge: "end" })}
            >
              {t("ads.entityChange.menu.endTime")}
            </DropdownMenuItem>
          ) : null}
          {duplicate ? (
            <DropdownMenuItem onClick={() => setOpen({ kind: "duplicate" })}>
              {t("ads.entityStructure.menu.duplicate")}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onClick={() => setOpen({ kind: "breakdown" })}>
            {t("ads.breakdown.menu")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setOpen({ kind: "history" })}>
            {t("ads.entityChange.menu.history")}
          </DropdownMenuItem>
          {canDelete && canSeeActors ? (
            <DropdownMenuItem
              onClick={() => setOpen({ kind: "delete" })}
              variant="destructive"
            >
              {t("ads.entityStructure.menu.delete")}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {open?.kind === "schedule" ? (
        <AdsEntityScheduleDialog
          edge={open.edge}
          onOpenChange={(next) => setOpen(next ? open : null)}
          row={row}
          workspaceId={workspaceId}
        />
      ) : null}
      {open?.kind === "history" ? (
        <AdsChangeHistorySheet
          canSeeActors={canSeeActors}
          me={me}
          onOpenChange={(next) => setOpen(next ? open : null)}
          scope={{
            title: t("ads.history.objectTitle", { name }),
            network: row.network,
            level: row.level,
            objectId: row.key,
            networkAccountId: row.account.adAccountId,
          }}
          workspaceId={workspaceId}
        />
      ) : null}
      {open?.kind === "breakdown" ? (
        <AdsBreakdownSheet
          onOpenChange={(next) => setOpen(next ? open : null)}
          row={row}
          workspaceId={workspaceId}
        />
      ) : null}
      {open?.kind === "duplicate" ? (
        <AdsEntityDuplicateDialog
          onOpenChange={(next) => setOpen(next ? open : null)}
          row={row}
          workspaceId={workspaceId}
        />
      ) : null}
      {open?.kind === "delete" ? (
        <AdsEntityDeleteDialog
          onOpenChange={(next) => setOpen(next ? open : null)}
          row={row}
          workspaceId={workspaceId}
        />
      ) : null}
      {open &&
      open.kind !== "schedule" &&
      open.kind !== "history" &&
      open.kind !== "breakdown" &&
      open.kind !== "duplicate" &&
      open.kind !== "delete" ? (
        <AdsEntityAmountDialog
          kind={open.kind}
          onOpenChange={(next) => setOpen(next ? open : null)}
          row={row}
          workspaceId={workspaceId}
        />
      ) : null}
    </>
  )
}
