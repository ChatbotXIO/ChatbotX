"use client"

import type { AttributedAdsRow } from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { TableCell } from "@chatbotx.io/ui/components/ui/table"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useTranslations } from "next-intl"
import type { AdsEntityControls } from "../hooks/use-ads-entity-controls"
import { AdsEntityAdvice } from "./ads-entity-advice"

/** The header checkbox: selects every switchable row of the page (up to 50); half-ticked when only some are. */
export function AdsEntitySelectAll({
  controls,
  rows,
}: {
  controls: AdsEntityControls
  rows: readonly AttributedAdsRow[]
}) {
  const t = useTranslations()
  const switchable = rows.filter(controls.canSwitch)
  const chosen = switchable.filter(controls.isSelected).length
  // At the 50 limit the rest cannot be added: that is as full as it gets.
  const all =
    chosen > 0 && (chosen === switchable.length || !controls.canSelectMore)
  return (
    <Checkbox
      aria-label={t("actions.selectAll")}
      checked={all}
      disabled={switchable.length === 0}
      indeterminate={chosen > 0 && !all}
      onCheckedChange={() => controls.setRowsSelected(switchable, !all)}
    />
  )
}

/** The row's checkbox for the bulk bar; empty for a row that cannot be switched. */
export function AdsEntitySelectCell({
  controls,
  name,
  row,
}: {
  controls: AdsEntityControls
  name: string
  row: AttributedAdsRow
}) {
  const t = useTranslations()
  const checked = controls.isSelected(row)
  return (
    <TableCell
      className={cn(
        "sticky left-0 z-10 w-10 min-w-10 max-w-10 bg-background group-hover/row:bg-muted",
      )}
    >
      {controls.canSwitch(row) ? (
        <Checkbox
          aria-label={t("ads.entity.select", { name })}
          checked={checked}
          disabled={!(checked || controls.canSelectMore)}
          onCheckedChange={() => controls.toggleSelected(row)}
        />
      ) : null}
    </TableCell>
  )
}

/** What the network answered for the row, and how long to wait before the next change. */
function RowResult({
  controls,
  row,
}: {
  controls: AdsEntityControls
  row: AttributedAdsRow
}) {
  const t = useTranslations()
  const result = controls.resultOf(row)
  if (!result) {
    return null
  }
  const seconds = controls.secondsToWait(row)
  const text = [
    t(`ads.entity.result.${result.outcome}`),
    result.code ? t(`ads.entity.code.${result.code}`) : null,
    seconds > 0 ? t("ads.entity.wait", { seconds }) : null,
  ]
    .filter(Boolean)
    .join(" · ")
  return (
    <span
      className="block max-w-full truncate text-muted-foreground text-xs"
      data-outcome={result.outcome}
      role="status"
      title={text}
    >
      {text}
    </span>
  )
}

/**
 * The row's own switch, apart from its delivery (shown under the name: a
 * paused campaign's ads keep their switch on and read "Campaign paused"). Off
 * goes at once; on asks first. Disabled while a change is in flight or Meta's
 * 30 s are running. The network's advice sits beside it, when it sent some.
 */
export function AdsEntityStatusCell({
  controls,
  name,
  row,
}: {
  controls: AdsEntityControls
  name: string
  row: AttributedAdsRow
}) {
  const t = useTranslations()
  const canSwitch = controls.canSwitch(row)
  const isOn = controls.isOn(row)
  return (
    <TableCell className="min-w-28 max-w-48 align-middle">
      <span className="flex flex-col items-start gap-1">
        {canSwitch ? (
          <Switch
            aria-label={t(
              isOn ? "ads.entity.turnOffRow" : "ads.entity.turnOnRow",
              {
                name,
              },
            )}
            checked={isOn}
            disabled={controls.isPending || controls.secondsToWait(row) > 0}
            onCheckedChange={(next) =>
              controls.requestStatus([row], next ? "active" : "paused")
            }
          />
        ) : null}
        <RowResult controls={controls} row={row} />
        <AdsEntityAdvice
          advice={controls.adviceOf(row)}
          hidden={controls.hiddenAdviceOf(row)}
          name={name}
          onHide={
            controls.canHideAdvice
              ? (adviceKey) => controls.hideAdvice(row, adviceKey)
              : undefined
          }
          onRestore={
            controls.canHideAdvice
              ? (adviceKey) => controls.restoreAdvice(row, adviceKey)
              : undefined
          }
        />
      </span>
    </TableCell>
  )
}
