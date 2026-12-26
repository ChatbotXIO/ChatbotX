"use client"

import {
  type CampaignTreeColumn,
  campaignTreeColumns,
} from "@chatbotx.io/business/ads-campaign-tree/schema"
import type { SavedView } from "@chatbotx.io/business/ads-saved-view/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { BookmarkIcon, Columns3Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import type { AdsCampaignsScope } from "../hooks/use-ads-campaigns-scope"
import { useAdsSavedViews } from "../hooks/use-ads-saved-views"
import { AdsSavedViewDialog } from "./ads-saved-view-dialog"
import { AdsSavedViewsManageDialog } from "./ads-saved-views-manage-dialog"

const COLUMN_LABEL_KEYS = {
  status: "ads.campaigns.column.status",
  budget: "ads.campaigns.column.budget",
  spendCap: "ads.campaigns.column.spendCap",
  schedule: "ads.campaigns.column.schedule",
  bid: "ads.campaigns.column.bid",
  review: "ads.campaigns.column.review",
  lastSynced: "ads.campaigns.column.lastSynced",
} as const satisfies Record<CampaignTreeColumn, string>

/** What a saved part is called when it is named as lost. */
const PART_LABEL_KEYS = {
  level: "ads.campaigns.views.part.level",
  network: "ads.campaigns.views.part.network",
  adAccountId: "ads.campaigns.views.part.adAccountId",
  status: "ads.campaigns.views.part.status",
  q: "ads.campaigns.views.part.q",
  sort: "ads.campaigns.views.part.sort",
  direction: "ads.campaigns.views.part.direction",
  columns: "ads.campaigns.views.part.columns",
} as const satisfies Record<keyof SavedView["config"], string>

function ColumnsMenu({ scope }: { scope: AdsCampaignsScope }) {
  const t = useTranslations()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button size="sm" type="button" variant="outline" />}
      >
        <Columns3Icon aria-hidden="true" />
        {t("ads.campaigns.views.columns.trigger")}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            {t("ads.campaigns.views.columns.label")}
          </DropdownMenuLabel>
          {campaignTreeColumns.options.map((column) => (
            <DropdownMenuCheckboxItem
              checked={scope.visibleColumns.includes(column)}
              closeOnClick={false}
              key={column}
              onCheckedChange={() => scope.toggleColumn(column)}
            >
              {t(COLUMN_LABEL_KEYS[column])}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ViewItems({
  heading,
  onApply,
  views,
}: {
  heading: string
  onApply: (view: SavedView) => void
  views: readonly SavedView[]
}) {
  if (views.length === 0) {
    return null
  }
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>{heading}</DropdownMenuLabel>
      {views.map((view) => (
        <DropdownMenuItem key={view.id} onClick={() => onApply(view)}>
          <span className="truncate">{view.name}</span>
        </DropdownMenuItem>
      ))}
    </DropdownMenuGroup>
  )
}

/**
 * The views menu of the Campaigns tab: switch to a saved view, save the
 * current state as one, manage them; and the column choice a view stores.
 */
export function AdsCampaignsViewsMenu({
  canManage,
  scope,
  workspaceId,
}: {
  /** The member manages ads: they may share a view. */
  canManage: boolean
  scope: AdsCampaignsScope
  workspaceId: string
}) {
  const t = useTranslations()
  const savedViews = useAdsSavedViews(workspaceId)
  const [isNaming, setNaming] = useState(false)
  const [isManaging, setManaging] = useState(false)
  const { views, query } = savedViews

  const apply = (view: SavedView) => {
    scope.applyView(view.config)
    if (view.ignored.length > 0) {
      toast.warning(
        t("ads.campaigns.views.ignored", {
          name: view.name,
          parts: view.ignored
            .map((part) => t(PART_LABEL_KEYS[part]))
            .join(", "),
        }),
      )
    }
  }

  const renderItems = () => {
    if (query.isError) {
      return (
        <DropdownMenuItem closeOnClick={false} onClick={() => query.refetch()}>
          {t("ads.campaigns.views.loadError")}
        </DropdownMenuItem>
      )
    }
    if (query.isPending) {
      return (
        <div aria-busy="true" className="space-y-1 p-1">
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-6 w-full" />
        </div>
      )
    }
    return (
      <>
        <ViewItems
          heading={t("ads.campaigns.views.shared")}
          onApply={apply}
          views={views.filter((view) => view.visibility === "shared")}
        />
        <ViewItems
          heading={t("ads.campaigns.views.personal")}
          onApply={apply}
          views={views.filter((view) => view.visibility === "personal")}
        />
        {query.hasNextPage ? (
          <DropdownMenuItem
            closeOnClick={false}
            disabled={query.isFetchingNextPage}
            onClick={() => query.fetchNextPage()}
          >
            {t("ads.campaigns.views.showMore", {
              shown: views.length,
              total: savedViews.total,
            })}
          </DropdownMenuItem>
        ) : null}
        {views.length > 0 ? <DropdownMenuSeparator /> : null}
      </>
    )
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <DropdownMenu
        // A shared view may have changed since the list was read: read it again whenever the menu opens.
        onOpenChange={(isOpen) => isOpen && query.refetch()}
      >
        <DropdownMenuTrigger
          render={<Button size="sm" type="button" variant="outline" />}
        >
          <BookmarkIcon aria-hidden="true" />
          {t("ads.campaigns.views.trigger")}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          {renderItems()}
          <DropdownMenuItem onClick={() => setNaming(true)}>
            {t("ads.campaigns.views.save")}
          </DropdownMenuItem>
          {views.length > 0 ? (
            <DropdownMenuItem onClick={() => setManaging(true)}>
              {t("ads.campaigns.views.manage.open")}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <ColumnsMenu scope={scope} />
      {isNaming ? (
        <AdsSavedViewDialog
          canManage={canManage}
          mode={{ kind: "create", config: scope.currentView() }}
          onClose={() => setNaming(false)}
          savedViews={savedViews}
        />
      ) : null}
      {isManaging ? (
        <AdsSavedViewsManageDialog
          canManage={canManage}
          currentView={scope.currentView()}
          onClose={() => setManaging(false)}
          savedViews={savedViews}
        />
      ) : null}
    </div>
  )
}
