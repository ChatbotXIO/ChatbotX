"use client"

import { cn } from "@chatbotx.io/ui/lib/utils"
import { useTranslations } from "next-intl"
import { useQueryStates } from "nuqs"
import {
  SectionNav,
  SectionNavLabel,
  SectionPhoneRow,
  type SectionRail,
  SectionRailTooltip,
  sectionNavItemClassName,
  sectionRailRowClassName,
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

/** The status filters: the column (a rail when not `open`) beside the list, and the row below `lg`. */
export function BroadcastStatusPanel({
  open,
  navId,
}: {
  open: boolean
  navId: string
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

  const rail: SectionRail = open ? "belowXl" : "always"
  const renderItem = (
    item: PanelItem,
    className: string,
    itemRail: SectionRail,
  ) => {
    const isActive = status === item.value && kind === item.kind
    const label = t(item.labelKey)
    const button = (
      <button
        aria-pressed={isActive}
        className={cn(
          sectionNavItemClassName(isActive),
          sectionRailRowClassName(itemRail),
          className,
        )}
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
          className="flex size-4 shrink-0 items-center justify-center"
        >
          <span className={cn("size-2.5 rounded-full", item.dotClassName)} />
        </span>
        <SectionNavLabel rail={itemRail}>{label}</SectionNavLabel>
      </button>
    )

    if (itemRail === "never") {
      return button
    }

    return (
      <SectionRailTooltip key={button.key} rail={itemRail} text={label}>
        {button}
      </SectionRailTooltip>
    )
  }

  return (
    <>
      <SectionNav id={navId} label={t("broadcasts.title")} rail={rail}>
        {PANEL_ITEMS.map((item) => renderItem(item, "text-start", rail))}
      </SectionNav>
      <SectionPhoneRow
        label={t("broadcasts.title")}
        selectionKey={kind ?? status ?? "all"}
      >
        {PANEL_ITEMS.map((item) =>
          renderItem(item, "shrink-0 whitespace-nowrap", "never"),
        )}
      </SectionPhoneRow>
    </>
  )
}
