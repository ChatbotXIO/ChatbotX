"use client"

import type { AttributedAdsRow } from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { TableCell } from "@chatbotx.io/ui/components/ui/table"
import { useTranslations } from "next-intl"
import type { AdsEntityControls } from "../hooks/use-ads-entity-controls"
import { AdsEntityAdvice } from "./ads-entity-advice"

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
    <TableCell className="w-10">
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
  return (
    <span
      className="block text-muted-foreground text-xs"
      data-outcome={result.outcome}
      role="status"
    >
      {t(`ads.entity.result.${result.outcome}`)}
      {result.code ? ` · ${t(`ads.entity.code.${result.code}`)}` : null}
      {seconds > 0 ? ` · ${t("ads.entity.wait", { seconds })}` : null}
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
    <TableCell className="min-w-28 align-top">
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
        <AdsEntityAdvice advice={controls.adviceOf(row)} name={name} />
      </span>
    </TableCell>
  )
}
