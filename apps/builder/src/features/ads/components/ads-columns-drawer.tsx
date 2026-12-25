"use client"

import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import {
  Sortable,
  SortableContent,
  SortableItem,
  SortableItemHandle,
} from "@chatbotx.io/ui/components/ui/sortable"
import { Columns3Icon, GripVerticalIcon, SearchIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import {
  ADS_COLUMN_IDS,
  ADS_COLUMN_PRESETS,
  type AdsColumnId,
  type AdsColumnPreset,
  columnDef,
  columnHelpKey,
  columnLabelKey,
  columnsFor,
} from "../lib/ads-columns"
import { AdsViewSheet, AdsViewToggle } from "./ads-view-sheet"

const GROUPS = ["own", "network"] as const
type ColumnGroup = (typeof GROUPS)[number]
const PRESETS = Object.keys(ADS_COLUMN_PRESETS) as AdsColumnPreset[]

const sameColumns = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index])

/** One group's shown columns, in order: drag, or move by keyboard with the handle, within the group. */
function ShownGroup({
  ids,
  label,
  onReorder,
  title,
}: {
  ids: readonly AdsColumnId[]
  label: (id: AdsColumnId) => string
  onReorder: (next: AdsColumnId[]) => void
  title: string
}) {
  const t = useTranslations()
  return (
    <div className="flex flex-col gap-1">
      <h4 className="text-muted-foreground text-xs">{title}</h4>
      <Sortable
        getItemLabel={(id) => {
          const found = ids.find((each) => each === id)
          return found ? label(found) : String(id)
        }}
        onValueChange={onReorder}
        orientation="vertical"
        value={[...ids]}
      >
        <SortableContent render={<ol className="flex flex-col gap-1" />}>
          {ids.map((id) => (
            <SortableItem
              key={id}
              render={
                <li className="flex items-center gap-2 rounded-md border bg-background px-2 py-1.5 text-sm" />
              }
              value={id}
            >
              <SortableItemHandle
                aria-label={t("ads.columnsDrawer.move", { column: label(id) })}
                className="rounded-sm p-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <GripVerticalIcon aria-hidden="true" className="size-4" />
              </SortableItemHandle>
              {label(id)}
            </SortableItem>
          ))}
        </SortableContent>
      </Sortable>
    </div>
  )
}

/**
 * "Customize columns": a preset, the shown columns in order, ours then the
 * network's as in the table (drag, or move by keyboard with the handle,
 * within a group), and every column to switch on or off, searchable.
 * `onChange(null)` is Reset. The columns are one layout for every level.
 */
export function AdsColumnsDrawer({
  columns: saved,
  network,
  onChange,
}: {
  /** The saved columns, every network's. */
  columns: readonly AdsColumnId[]
  /** The network picked in the filter; null for all. Columns only other networks have are neither listed nor changed. */
  network: ContactActivityAdProvider | null
  onChange: (columns: readonly AdsColumnId[] | null) => void
}) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState("")
  const columns = columnsFor(saved, network)
  const hidden = saved.filter((id) => !columns.includes(id))
  const label = (id: AdsColumnId) => t(columnLabelKey(id))
  const query = search.trim().toLocaleLowerCase()
  const shownIn = (group: ColumnGroup) =>
    columns.filter((id) => columnDef(id).group === group)
  // A change keeps the columns this network does not show: they come back on another network.
  const change = (next: readonly AdsColumnId[]) =>
    onChange([...next, ...hidden])
  const toggle = (id: AdsColumnId, checked: boolean) =>
    change(
      checked ? [...columns, id] : columns.filter((column) => column !== id),
    )

  return (
    <>
      <Button onClick={() => setOpen(true)} type="button" variant="outline">
        <Columns3Icon aria-hidden="true" />
        {t("ads.columnsDrawer.open")}
      </Button>
      <AdsViewSheet
        description={t("ads.columnsDrawer.description")}
        onOpenChange={setOpen}
        onReset={() => onChange(null)}
        open={open}
        title={t("ads.columnsDrawer.title")}
      >
        <section
          aria-labelledby="ads-columns-presets"
          className="flex flex-col gap-2"
        >
          <h3 className="font-medium text-sm" id="ads-columns-presets">
            {t("ads.columnsDrawer.presets")}
          </h3>
          <div className="flex flex-wrap gap-2">
            {PRESETS.map((preset) => (
              <Button
                aria-pressed={sameColumns(
                  columns,
                  columnsFor(ADS_COLUMN_PRESETS[preset], network),
                )}
                key={preset}
                onClick={() => onChange(ADS_COLUMN_PRESETS[preset])}
                size="sm"
                type="button"
                variant="outline"
              >
                {t(`ads.columnsDrawer.preset.${preset}`)}
              </Button>
            ))}
          </div>
        </section>
        <section
          aria-labelledby="ads-columns-shown"
          className="flex flex-col gap-2"
        >
          <h3 className="font-medium text-sm" id="ads-columns-shown">
            {t("ads.columnsDrawer.shown", { count: columns.length })}
          </h3>
          <p className="text-muted-foreground text-xs">
            {t("ads.columnsDrawer.reorderHint")}
          </p>
          {GROUPS.map((group) => {
            const ids = shownIn(group)
            if (ids.length === 0) {
              return null
            }
            return (
              <ShownGroup
                ids={ids}
                key={group}
                label={label}
                // The table shows ours first, then the network's: so is the saved order.
                onReorder={(next) =>
                  change(
                    GROUPS.flatMap((each) =>
                      each === group ? next : shownIn(each),
                    ),
                  )
                }
                title={t(`ads.attributed.groups.${group}`)}
              />
            )
          })}
        </section>
        <div className="relative">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label={t("ads.columnsDrawer.search")}
            className="pl-9"
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("ads.columnsDrawer.search")}
            type="search"
            value={search}
          />
        </div>
        {GROUPS.map((group) => {
          const ids = columnsFor(ADS_COLUMN_IDS, network).filter(
            (id) =>
              columnDef(id).group === group &&
              label(id).toLocaleLowerCase().includes(query),
          )
          if (ids.length === 0) {
            return null
          }
          return (
            <section
              aria-labelledby={`ads-columns-${group}`}
              className="flex flex-col"
              key={group}
            >
              <h3 className="font-medium text-sm" id={`ads-columns-${group}`}>
                {t(`ads.attributed.groups.${group}`)}
              </h3>
              <ul className="divide-y">
                {ids.map((id) => {
                  const checked = columns.includes(id)
                  return (
                    <AdsViewToggle
                      checked={checked}
                      disabled={checked && columns.length === 1}
                      help={
                        columnHelpKey(id)
                          ? t(columnHelpKey(id) as string)
                          : null
                      }
                      key={id}
                      label={label(id)}
                      onCheckedChange={(next) => toggle(id, next)}
                    />
                  )
                })}
              </ul>
            </section>
          )
        })}
      </AdsViewSheet>
    </>
  )
}
