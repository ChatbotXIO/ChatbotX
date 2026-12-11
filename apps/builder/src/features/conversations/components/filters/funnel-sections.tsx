"use client"

import { type OrderStatus, orderStatuses } from "@chatbotx.io/database/partials"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import {
  RadioGroup,
  RadioGroupItem,
} from "@chatbotx.io/ui/components/ui/radio-group"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { ChevronDownIcon, SearchIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { type ReactNode, useId, useState } from "react"
import { useContactAssigneeMultiSelectOptions } from "@/features/users/provider/user-hook"
import {
  type OrderStatusSide,
  setHasOrder,
  toggleAssignee,
  toggleOrderStatus,
} from "../../lib/filter-by-changes"
import { MAX_FILTER_VALUES } from "../../schema/query"
import {
  LimitHint,
  ListSkeleton,
  OptionRow,
  type PanelProps,
} from "./filter-rows"

const ORDER_STATUS_LABEL_KEY = {
  pending: "orders.statuses.pending",
  accepted: "orders.statuses.accepted",
  shipped: "orders.statuses.shipped",
  concluded: "orders.statuses.concluded",
  cancelled: "orders.statuses.cancelled",
} as const satisfies Record<OrderStatus, string>

type FunnelPickerFieldProps = {
  label: string
  /** What is chosen, in a few words; empty while the field filters nothing. */
  summary: readonly string[]
  /** Shown while nothing is chosen (the field's "no filter" value). */
  emptyLabel: string
  children: ReactNode
}

/** How many chosen values the trigger names before it adds "+N". */
const SUMMARY_NAMED = 2

/**
 * A funnel field shaped like its Channel and Status selects: a label over a
 * select-like trigger that names the choice, opening the panel in a dropdown
 * of the trigger's width that scrolls inside, so the funnel stays short.
 */
function FunnelPickerField({
  children,
  emptyLabel,
  label,
  summary,
}: FunnelPickerFieldProps) {
  const labelId = useId()
  const triggerId = useId()
  const valueId = useId()
  const shownId = useId()
  const restId = useId()
  const named = summary.slice(0, SUMMARY_NAMED).join(", ")
  const rest = summary.length - SUMMARY_NAMED
  return (
    <div className="grid gap-2">
      {/* Clicking the label activates the trigger (opens the picker), like a native label. */}
      <Label htmlFor={triggerId} id={labelId}>
        {label}
      </Label>
      <Popover>
        <PopoverTrigger
          // Named by the label plus the text it shows (WCAG 2.5.3: the visible words are in the name), like a select
          // announcing its value; when the "+N" cuts the list, the whole choice is its description (a short choice is already read in full).
          aria-describedby={rest > 0 ? valueId : undefined}
          aria-labelledby={
            rest > 0
              ? `${labelId} ${shownId} ${restId}`
              : `${labelId} ${shownId}`
          }
          className="flex h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 py-2 text-start text-sm shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30 dark:hover:bg-input/50"
          id={triggerId}
        >
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              summary.length === 0 && "text-muted-foreground",
            )}
            id={shownId}
          >
            {summary.length === 0 ? emptyLabel : named}
          </span>
          {rest > 0 && (
            <span
              className="shrink-0 text-muted-foreground text-xs"
              id={restId}
            >
              +{rest}
            </span>
          )}
          <ChevronDownIcon
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground"
          />
          {rest > 0 && (
            <span className="sr-only" id={valueId}>
              {summary.join(", ")}
            </span>
          )}
        </PopoverTrigger>
        <PopoverContent
          align="start"
          aria-label={label}
          className="w-(--anchor-width) overflow-y-auto p-1.5"
          // Never taller than the room under the trigger; the list scrolls inside.
          style={{
            maxHeight: "min(24rem, calc(var(--available-height) - 0.5rem))",
          }}
        >
          {children}
        </PopoverContent>
      </Popover>
    </div>
  )
}

function OrdersPanel({ filters, onChange }: PanelProps) {
  const t = useTranslations()
  const hasOrderValue =
    filters.hasOrder === undefined ? "any" : String(filters.hasOrder)
  const statusRows = (side: OrderStatusSide, selected?: OrderStatus[]) =>
    orderStatuses.options.map((status) => (
      <OptionRow
        checked={selected?.includes(status) ?? false}
        // "No order" cannot be asked together with a status the order must have.
        disabled={side === "include" && filters.hasOrder === false}
        key={status}
        onCheckedChange={() =>
          onChange(toggleOrderStatus(filters, side, status))
        }
      >
        {t(ORDER_STATUS_LABEL_KEY[status])}
      </OptionRow>
    ))
  return (
    <div className="flex flex-col gap-3">
      <RadioGroup
        className="gap-1"
        onValueChange={(value) =>
          onChange(
            setHasOrder(
              filters,
              value === "any" ? undefined : value === "true",
            ),
          )
        }
        value={hasOrderValue}
      >
        {(
          [
            ["any", "inboxFilters.filterBy.orderAny"],
            ["true", "inboxFilters.filterBy.orderHas"],
            ["false", "inboxFilters.filterBy.orderNone"],
          ] as const
        ).map(([value, labelKey]) => (
          // biome-ignore lint/a11y/noLabelWithoutControl: the radio component renders the control
          <label
            className="flex min-h-8 cursor-pointer items-center gap-2.5 rounded-md px-2 text-sm hover:bg-accent"
            key={value}
          >
            <RadioGroupItem value={value} />
            {t(labelKey)}
          </label>
        ))}
      </RadioGroup>
      <fieldset className="flex flex-col gap-1">
        <legend className="px-2 pb-1 font-medium text-muted-foreground text-xs">
          {t("inboxFilters.filterBy.statusIs")}
        </legend>
        {statusRows("include", filters.orderStatuses)}
      </fieldset>
      <fieldset className="flex flex-col gap-1">
        <legend className="px-2 pb-1 font-medium text-muted-foreground text-xs">
          {t("inboxFilters.filterBy.statusIsNot")}
        </legend>
        {statusRows("exclude", filters.excludeOrderStatuses)}
      </fieldset>
    </div>
  )
}

/** Agents and inbox teams under their headings, with "Unassigned" first; any of them may be ticked. */
type AssigneeOptions = ReturnType<typeof useContactAssigneeMultiSelectOptions>

function AssigneePanel({
  filters,
  groups,
  isPending,
  onChange,
}: PanelProps & AssigneeOptions) {
  const t = useTranslations()
  const [search, setSearch] = useState("")
  const query = search.trim().toLowerCase()
  const matches = (label: string) => label.toLowerCase().includes(query)
  const unassignedLabel = t("inboxFilters.filterBy.unassigned")
  const isAtLimit = (filters.assignedIds?.length ?? 0) >= MAX_FILTER_VALUES
  const row = (value: string, label: string) => (
    <OptionRow
      checked={filters.assignedIds?.includes(value) ?? false}
      disabled={isAtLimit && !filters.assignedIds?.includes(value)}
      key={value}
      onCheckedChange={() => onChange(toggleAssignee(filters, value))}
    >
      <span className="truncate">{label}</span>
    </OptionRow>
  )
  const visibleGroups = groups
    .map((group) => ({
      heading: group.heading,
      options: group.options.filter((option) => matches(option.label)),
    }))
    .filter((group) => group.options.length > 0)
  const showUnassigned = matches(unassignedLabel)
  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <SearchIcon
          aria-hidden
          className="absolute start-2.5 top-2.5 size-4 text-muted-foreground"
        />
        <Input
          aria-label={t("inboxFilters.filterBy.searchAssignees")}
          className="ps-8"
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t("inboxFilters.filterBy.searchAssignees")}
          value={search}
        />
      </div>
      {isPending && <ListSkeleton />}
      {!isPending && (
        <div className="flex flex-col gap-1">
          {showUnassigned && row("unassigned", unassignedLabel)}
          {visibleGroups.map((group) => (
            <div className="flex flex-col gap-1" key={group.heading}>
              <p className="px-2 pt-1 font-medium text-muted-foreground text-xs">
                {group.heading}
              </p>
              {group.options.map((option) => row(option.value, option.label))}
            </div>
          ))}
          {!showUnassigned && visibleGroups.length === 0 && (
            <p className="px-2 py-4 text-center text-muted-foreground text-sm">
              {t("actions.noRecordFound")}
            </p>
          )}
        </div>
      )}
      {isAtLimit && <LimitHint />}
    </div>
  )
}

/** The funnel's Assignee field: the chosen agents and teams, "Unassigned" first. */
export function AssigneeSection({ filters, onChange }: PanelProps) {
  const t = useTranslations()
  const options = useContactAssigneeMultiSelectOptions({
    groupLabels: {
      agents: t("pipelines.item.assigneesMembers"),
      teams: t("pipelines.item.assigneesTeams"),
    },
  })
  const labelOf = new Map<string, string>([
    ["unassigned", t("inboxFilters.filterBy.unassigned")],
    ...options.groups.flatMap((group) =>
      group.options.map((option): [string, string] => [
        option.value,
        option.label,
      ]),
    ),
  ])
  // An id whose agent or team is not loaded (yet, or any more) is still counted.
  const summary = (filters.assignedIds ?? []).map(
    (id) => labelOf.get(id) ?? "…",
  )
  return (
    <FunnelPickerField
      emptyLabel={t("inboxFilters.rail.optionAll")}
      label={t("inboxFilters.filterBy.assignee")}
      summary={summary}
    >
      <AssigneePanel filters={filters} onChange={onChange} {...options} />
    </FunnelPickerField>
  )
}

/** The funnel's Orders field; the caller renders it only for a workspace with a store. */
export function OrdersSection({ filters, onChange }: PanelProps) {
  const t = useTranslations()
  const hasOrderLabel =
    filters.hasOrder === undefined
      ? []
      : [
          t(
            filters.hasOrder
              ? "inboxFilters.filterBy.orderHas"
              : "inboxFilters.filterBy.orderNone",
          ),
        ]
  const statusLabel = (status: OrderStatus) => t(ORDER_STATUS_LABEL_KEY[status])
  const summary = [
    ...hasOrderLabel,
    ...(filters.orderStatuses ?? []).map(statusLabel),
    // "Is not": the same status names, marked as excluded.
    ...(filters.excludeOrderStatuses ?? []).map(
      (status) => `≠ ${statusLabel(status)}`,
    ),
  ]
  return (
    <FunnelPickerField
      emptyLabel={t("inboxFilters.filterBy.orderAny")}
      label={t("inboxFilters.filterBy.orders")}
      summary={summary}
    >
      <OrdersPanel filters={filters} onChange={onChange} />
    </FunnelPickerField>
  )
}
