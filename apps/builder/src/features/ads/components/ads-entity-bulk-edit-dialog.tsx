"use client"

import type { AdsLevel } from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import type {
  BulkUpdateEntitiesOutput,
  PreviewBulkChangeOutput,
} from "@chatbotx.io/business/ads-entity-management/entity-bulk-schema"
import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { Loader2Icon, TriangleAlertIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import { useAdsBulkChange } from "../hooks/use-ads-bulk-change"
import {
  type BulkEditDraft,
  EMPTY_BULK_EDIT_DRAFT,
  markApplyAnswered,
  markApplyUnanswered,
  operationOf,
  unansweredApplyKeyOf,
  unansweredApplyOf,
} from "../lib/ads-entity-bulk-edit"
import {
  idempotencyKeyOf,
  operationAnswered,
} from "../lib/ads-entity-structure-keys"
import { AdsEntityBulkEditForm } from "./ads-entity-bulk-edit-form"
import {
  AdsEntityBulkPreviewTable,
  AdsEntityBulkResultTable,
} from "./ads-entity-bulk-edit-table"

type Step =
  | { name: "edit" }
  | { name: "review"; preview: PreviewBulkChangeOutput }
  | {
      name: "done"
      preview: PreviewBulkChangeOutput
      results: BulkUpdateEntitiesOutput["results"]
    }

/**
 * Change up to 50 selected Meta objects at once, in steps: pick what to change
 * and type it, Check (the network is read now: each row says what it would hold
 * and why it is left out), confirm spend warnings, Apply, then each row's
 * answer in words. Rows never roll back; a left-out row changes nothing.
 */
export function AdsEntityBulkEditDialog({
  ids,
  leftOut,
  level,
  onOpenChange,
  workspaceId,
}: {
  ids: string[]
  /** Selected rows that are not on Meta: shown as left out, never sent. */
  leftOut: number
  level: AdsLevel
  onOpenChange: (open: boolean) => void
  workspaceId: string
}) {
  const t = useTranslations()
  const change = useAdsBulkChange()
  const formId = useId()
  const confirmId = useId()
  const [draft, setDraft] = useState<BulkEditDraft>(EMPTY_BULK_EDIT_DRAFT)
  const unansweredKey = unansweredApplyKeyOf(workspaceId, level, ids)
  // An Apply that got no answer is resumed as it was: same rows, token and key.
  const [step, setStep] = useState<Step>(() => {
    const unanswered = unansweredApplyOf(unansweredKey)
    return unanswered
      ? { name: "review", preview: unanswered }
      : { name: "edit" }
  })
  const [hasPendingApply, setHasPendingApply] = useState(
    () => unansweredApplyOf(unansweredKey) !== undefined,
  )
  const [isConfirmed, setIsConfirmed] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const operation = operationOf(draft)

  const check = async () => {
    if (!operation) {
      return
    }
    setMessage(null)
    try {
      const preview = await change.preview({
        workspaceId,
        network: "meta",
        level,
        ids,
        operation,
      })
      setIsConfirmed(false)
      setStep({ name: "review", preview })
    } catch {
      setMessage(t("ads.entityChange.failed"))
    }
  }

  const apply = async (preview: PreviewBulkChangeOutput) => {
    if (preview.previewToken === null) {
      return
    }
    setMessage(null)
    // One key per preview: a retry after a lost answer is a replay of the same call, never a second change.
    const operationName = `bulk:${preview.previewToken}`
    markApplyUnanswered(unansweredKey, preview)
    setHasPendingApply(true)
    try {
      const { results } = await change.apply({
        workspaceId,
        network: "meta",
        level,
        rows: preview.applicable,
        previewToken: preview.previewToken,
        confirmSpend: hasWarning(preview) ? true : undefined,
        idempotencyKey: idempotencyKeyOf(operationName),
      })
      operationAnswered(operationName)
      markApplyAnswered(unansweredKey)
      setHasPendingApply(false)
      setStep({ name: "done", preview, results })
    } catch {
      setMessage(t("ads.entityChange.failed"))
    }
  }

  const body = () => {
    if (change.isPreviewing) {
      return (
        <div className="flex flex-col gap-2" data-testid="bulk-edit-loading">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      )
    }
    if (step.name === "edit") {
      return (
        <AdsEntityBulkEditForm
          draft={draft}
          formId={formId}
          onChange={setDraft}
          onSubmit={check}
        />
      )
    }
    if (step.name === "done") {
      const countOf = (...outcomes: string[]) =>
        step.results.filter((result) => outcomes.includes(result.outcome))
          .length
      const unknown = countOf("unverified")
      const notSaved = countOf("rejected", "unchanged")
      return (
        <div className="flex min-w-0 flex-col gap-3" role="status">
          <p className="text-sm">
            {t("ads.entity.bulkEdit.saved", {
              count: countOf("updated", "accepted"),
            })}{" "}
            {notSaved > 0
              ? `${t("ads.entity.bulkEdit.notSaved", { count: notSaved })} `
              : ""}
            {unknown > 0
              ? t("ads.entity.bulkEdit.unverified", { count: unknown })
              : ""}
          </p>
          <AdsEntityBulkResultTable
            results={step.results}
            rows={step.preview.rows}
          />
        </div>
      )
    }
    const { preview } = step
    const skipped = preview.rows.length - preview.applicable.length
    return (
      <div className="flex min-w-0 flex-col gap-3">
        {leftOut > 0 ? (
          <p className="text-muted-foreground text-xs">
            {t("ads.entity.bulkEdit.notMeta", { count: leftOut })}
          </p>
        ) : null}
        {preview.applicable.length === 0 ? (
          <Alert variant="destructive">
            <TriangleAlertIcon aria-hidden="true" />
            <AlertDescription role="alert">
              {t("ads.entity.bulkEdit.nothing")}
            </AlertDescription>
          </Alert>
        ) : (
          <p className="text-sm">
            {t("ads.entity.bulkEdit.ready", {
              count: preview.applicable.length,
            })}{" "}
            {skipped > 0
              ? t("ads.entity.bulkEdit.skipped", { count: skipped })
              : ""}
          </p>
        )}
        <AdsEntityBulkPreviewTable rows={preview.rows} />
        {hasWarning(preview) ? (
          <div className="flex items-start gap-2">
            <Checkbox
              checked={isConfirmed}
              id={confirmId}
              onCheckedChange={(checked) => setIsConfirmed(checked === true)}
            />
            <Label className="font-normal text-sm" htmlFor={confirmId}>
              {t("ads.entity.bulkEdit.confirmSpend")}
            </Label>
          </div>
        ) : null}
      </div>
    )
  }

  const footer = () => {
    if (step.name === "edit") {
      return (
        <Button
          disabled={operation === null || change.isPreviewing}
          form={formId}
          type="submit"
        >
          {change.isPreviewing ? (
            <Loader2Icon aria-hidden="true" className="animate-spin" />
          ) : null}
          {t("ads.entity.bulkEdit.check")}
        </Button>
      )
    }
    if (step.name === "done") {
      return (
        <Button onClick={() => onOpenChange(false)} type="button">
          {t("ads.entity.bulkEdit.close")}
        </Button>
      )
    }
    const { preview } = step
    const canApply =
      preview.previewToken !== null &&
      preview.applicable.length > 0 &&
      !change.isApplying &&
      (!hasWarning(preview) || isConfirmed)
    return (
      <>
        {hasPendingApply ? null : (
          <Button
            disabled={change.isApplying}
            onClick={() => setStep({ name: "edit" })}
            type="button"
            variant="outline"
          >
            {t("ads.entity.bulkEdit.back")}
          </Button>
        )}
        <Button
          disabled={!canApply}
          onClick={() => apply(preview)}
          type="button"
        >
          {change.isApplying ? (
            <Loader2Icon aria-hidden="true" className="animate-spin" />
          ) : null}
          {t("ads.entity.bulkEdit.apply", { count: preview.applicable.length })}
        </Button>
      </>
    )
  }

  return (
    // A call that is still running cannot be walked away from: the answer (and the key that makes a retry safe) lives in this dialog.
    <Dialog
      onOpenChange={(isOpen) =>
        change.isApplying ? undefined : onOpenChange(isOpen)
      }
      open
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {t("ads.entity.bulkEdit.title", { count: ids.length })}
          </DialogTitle>
          <DialogDescription>
            {t("ads.entity.bulkEdit.description")}
          </DialogDescription>
        </DialogHeader>
        {body()}
        {message ? (
          <p className="text-destructive text-sm" role="alert">
            {message}
          </p>
        ) : null}
        <DialogFooter>{footer()}</DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** True when an applicable row carries a spend warning: the person confirms them before Apply. */
const hasWarning = (preview: PreviewBulkChangeOutput): boolean => {
  const applicableIds = new Set(preview.applicable.map((row) => row.id))
  return preview.rows.some(
    (row) => applicableIds.has(row.id) && row.warnings.length > 0,
  )
}
