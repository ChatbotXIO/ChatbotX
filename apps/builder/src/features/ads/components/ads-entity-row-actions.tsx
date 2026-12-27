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
import { AdsEntityAmountDialog } from "./ads-entity-amount-dialog"

/**
 * The "..." menu of a campaign tree row with the changes its object allows:
 * budget (where the object holds it) and the campaign's spend cap. Each opens
 * its own dialog; nothing is sent from the menu.
 */
export function AdsEntityRowActions({
  budget,
  row,
  spendCap,
  workspaceId,
}: {
  budget: boolean
  row: CampaignTreeRow
  spendCap: boolean
  workspaceId: string
}) {
  const t = useTranslations()
  const [open, setOpen] = useState<AmountKind | null>(null)
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={t("ads.performance.rowActions.menuAria", {
                name: row.name ?? row.key,
              })}
              size="icon"
              variant="ghost"
            />
          }
        >
          <EllipsisIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-max">
          {budget ? (
            <DropdownMenuItem onClick={() => setOpen("budget")}>
              {t("ads.entityChange.menu.budget")}
            </DropdownMenuItem>
          ) : null}
          {spendCap ? (
            <DropdownMenuItem onClick={() => setOpen("spendCap")}>
              {t("ads.entityChange.menu.spendCap")}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {open ? (
        <AdsEntityAmountDialog
          kind={open}
          onOpenChange={(next) => setOpen(next ? open : null)}
          row={row}
          workspaceId={workspaceId}
        />
      ) : null}
    </>
  )
}
