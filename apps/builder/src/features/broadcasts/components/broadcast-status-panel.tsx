"use client"

import { cn } from "@chatbotx.io/ui/lib/utils"
import { useTranslations } from "next-intl"
import { useQueryStates } from "nuqs"
import {
  SectionPanel,
  sectionPanelItemClassName,
} from "@/components/section-panel"
import {
  BROADCAST_FILTER_STATUSES,
  type BroadcastFilterStatus,
  type BroadcastKind,
  type BroadcastStatusLabelKey,
  broadcastStatusConfig,
} from "../lib/broadcast-status"
import { broadcastsSearchParsers } from "../schema/search-parsers"

type PanelItem = {
  /** Set for a status filter; `kind` is set for the "Repeating" filter. */
  value: BroadcastFilterStatus | null
  kind: BroadcastKind | null
  labelKey: BroadcastStatusLabelKey | "broadcasts.filters.all"
  dotClassName: string
}

const PANEL_ITEMS: PanelItem[] = [
  {
    value: null,
    kind: null,
    labelKey: "broadcasts.filters.all",
    dotClassName: "bg-primary",
  },
  ...BROADCAST_FILTER_STATUSES.map((value) => ({
    value,
    kind: null,
    labelKey: broadcastStatusConfig[value].labelKey,
    dotClassName: broadcastStatusConfig[value].dotClassName,
  })),
  {
    value: null,
    kind: "repeating",
    labelKey: broadcastStatusConfig.recurring.labelKey,
    dotClassName: broadcastStatusConfig.recurring.dotClassName,
  },
]

export function BroadcastStatusPanel({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const t = useTranslations()
  const [{ status, kind }, setQuery] = useQueryStates(
    {
      status: broadcastsSearchParsers.status,
      kind: broadcastsSearchParsers.kind,
      page: broadcastsSearchParsers.page,
    },
    { shallow: false, clearOnDefault: true },
  )

  if (!open) {
    return null
  }

  return (
    <SectionPanel
      collapseLabel={t("broadcasts.panel.collapse")}
      onCollapse={() => onOpenChange(false)}
      title={t("broadcasts.title")}
    >
      {PANEL_ITEMS.map((item) => {
        const isActive = status === item.value && kind === item.kind
        return (
          <button
            aria-pressed={isActive}
            className={cn(sectionPanelItemClassName(isActive), "h-9")}
            key={item.kind ?? item.value ?? "all"}
            onClick={() => {
              if (!isActive) {
                setQuery({ status: item.value, kind: item.kind, page: 1 })
              }
            }}
            type="button"
          >
            <span
              aria-hidden="true"
              className={cn(
                "size-2.5 shrink-0 rounded-full",
                item.dotClassName,
              )}
            />
            {t(item.labelKey)}
          </button>
        )
      })}
    </SectionPanel>
  )
}
