"use client"

import { MAX_ENTITY_IDS } from "@chatbotx.io/business/ads-entity-management/schema"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useTranslations } from "next-intl"
import { useState } from "react"
import type { AdsEntityControls } from "../hooks/use-ads-entity-controls"
import { entityIdOf } from "../lib/ads-entity-rows"
import { AdsEntityBulkEditDialog } from "./ads-entity-bulk-edit-dialog"

/** The chosen rows (up to 50): turn them all on (asks first) or off. */
export function AdsEntityBulkBar({
  controls,
}: {
  controls: AdsEntityControls
}) {
  const t = useTranslations()
  // What the edit was opened for, kept apart from the selection: the report is read again when rows change, and a row that left the filter must not take the result with it.
  const [editing, setEditing] = useState<{
    ids: string[]
    leftOut: number
    level: AdsEntityControls["level"]
  } | null>(null)
  const count = controls.selectedRows.length
  // Names, budgets and schedules change on Meta only; any other selected row is left out of the edit.
  const metaIds = controls.selectedRows.flatMap((row) => {
    const id = row.network === "meta" ? entityIdOf(row, controls.level) : null
    return id === null ? [] : [id]
  })
  return (
    <>
      {editing ? (
        <AdsEntityBulkEditDialog
          ids={editing.ids}
          leftOut={editing.leftOut}
          level={editing.level}
          onOpenChange={(open) => (open ? undefined : setEditing(null))}
          workspaceId={controls.workspaceId}
        />
      ) : null}
      {count === 0 ? null : (
        <section
          aria-label={t("ads.entity.bulk.label")}
          className="flex items-center gap-2 overflow-x-auto whitespace-nowrap rounded-md border bg-muted/50 px-3 py-2 text-sm"
        >
          <span className="font-medium">
            {t("ads.entity.bulk.selected", { count })}
          </span>
          {controls.canSelectMore ? null : (
            <span className="text-muted-foreground text-xs">
              {t("ads.entity.bulk.max", { max: MAX_ENTITY_IDS })}
            </span>
          )}
          <span className="ms-auto flex shrink-0 gap-2">
            {metaIds.length > 0 ? (
              <Button
                disabled={controls.isPending}
                onClick={() =>
                  setEditing({
                    ids: metaIds,
                    leftOut: count - metaIds.length,
                    level: controls.level,
                  })
                }
                size="sm"
                type="button"
                variant="outline"
              >
                {t("ads.entity.bulkEdit.action")}
              </Button>
            ) : null}
            <Button
              disabled={controls.isPending}
              onClick={() =>
                controls.requestStatus(controls.selectedRows, "active")
              }
              size="sm"
              type="button"
              variant="outline"
            >
              {t("ads.entity.bulk.turnOn")}
            </Button>
            <Button
              disabled={controls.isPending}
              onClick={() =>
                controls.requestStatus(controls.selectedRows, "paused")
              }
              size="sm"
              type="button"
              variant="outline"
            >
              {t("ads.entity.bulk.turnOff")}
            </Button>
            <Button
              onClick={controls.clearSelection}
              size="sm"
              type="button"
              variant="ghost"
            >
              {t("ads.entity.bulk.clear")}
            </Button>
          </span>
        </section>
      )}
    </>
  )
}

/** Turning on may start spending: it is confirmed here, never in the API. */
export function AdsEntityConfirmDialog({
  controls,
}: {
  controls: AdsEntityControls
}) {
  const t = useTranslations()
  const count = controls.confirming?.length ?? 0
  const noun = t(controls.confirmNounKey, { count })
  return (
    <AlertDialog
      onOpenChange={(open) => (open ? undefined : controls.cancelTurnOn())}
      open={count > 0}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("ads.entity.confirm.title", { count, noun })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("ads.entity.confirm.body")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("actions.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={(event) => {
              event.preventDefault()
              controls.confirmTurnOn().catch(() => undefined)
            }}
          >
            {t("ads.entity.confirm.action")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
