"use client"

import type { CampaignTreeRow } from "@chatbotx.io/business/ads-campaign-tree/schema"
import {
  type EntityChange,
  type EntityChangeResult,
  NO_END_TIME,
  type PreviewChangeOutput,
} from "@chatbotx.io/business/ads-entity-management/entity-change-schema"
import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Loader2Icon, TriangleAlertIcon } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { useId, useState } from "react"
import {
  entityTargetOf,
  useAdsEntityChange,
} from "../hooks/use-ads-entity-change"
import { toScheduleTime } from "../lib/ads-entity-change"
import { useEntityCodeText, useEntityResultText } from "./ads-entity-result"

export type ScheduleEdge = "start" | "end"

type Step =
  | { name: "edit" }
  | { name: "review"; change: EntityChange; preview: PreviewChangeOutput }
  | { name: "done"; result: EntityChangeResult }

/**
 * Move an ad set's start or end time in steps: pick the time, Check (the
 * network is read now), Apply, then the answer in words. One edge per call;
 * the network takes the next change of the ad set after 30 seconds, and the
 * dialog says so.
 */
export function AdsEntityScheduleDialog({
  edge,
  onOpenChange,
  row,
  workspaceId,
}: {
  edge: ScheduleEdge
  onOpenChange: (open: boolean) => void
  row: CampaignTreeRow
  workspaceId: string
}) {
  const t = useTranslations()
  const locale = useLocale()
  const change = useAdsEntityChange()
  const codeText = useEntityCodeText()
  const resultText = useEntityResultText()
  const inputId = useId()
  const [step, setStep] = useState<Step>({ name: "edit" })
  const [typed, setTyped] = useState("")
  const [message, setMessage] = useState<string | null>(null)
  const target = entityTargetOf(workspaceId, row)
  const currentAt =
    (edge === "start" ? row.settings?.startAt : row.settings?.endAt) ?? null
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const timeText = (value: string | null) =>
    value === null || value === NO_END_TIME
      ? t("ads.history.none")
      : new Intl.DateTimeFormat(locale, {
          dateStyle: "medium",
          timeStyle: "short",
        }).format(new Date(value))
  const details = {
    currency: null,
    decimals: 2,
    minimumBudget: null,
  } as const

  const check = async () => {
    const at = toScheduleTime(typed)
    if (at === null) {
      setMessage(t("ads.entityChange.schedule.invalid"))
      return
    }
    setMessage(null)
    const next: EntityChange = { kind: "schedule", edge, at }
    try {
      setStep({
        name: "review",
        change: next,
        preview: await change.preview(target, next),
      })
    } catch {
      setMessage(t("ads.entityChange.failed"))
    }
  }

  const apply = async (review: Extract<Step, { name: "review" }>) => {
    setMessage(null)
    try {
      const { result } = await change.update({
        ...target,
        change: review.change,
        expected: review.preview.current ?? NO_END_TIME,
        previewToken: review.preview.previewToken ?? undefined,
      })
      setStep({ name: "done", result })
    } catch {
      setMessage(t("ads.entityChange.failed"))
    }
  }

  const body = () => {
    if (step.name === "edit") {
      return (
        <form
          className="flex flex-col gap-3"
          id={`${inputId}-form`}
          onSubmit={(event) => {
            event.preventDefault()
            check()
          }}
        >
          <p className="text-sm">
            {t("ads.entityChange.schedule.current", {
              time: timeText(currentAt),
            })}
          </p>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={inputId}>
              {t("ads.entityChange.schedule.newTime")}
            </Label>
            <Input
              aria-describedby={`${inputId}-hint`}
              aria-invalid={message ? true : undefined}
              id={inputId}
              onChange={(event) => {
                setTyped(event.target.value)
                setMessage(null)
              }}
              type="datetime-local"
              value={typed}
            />
            <p className="text-muted-foreground text-xs" id={`${inputId}-hint`}>
              {row.account.timezone
                ? t("ads.entityChange.schedule.zoneHintAccount", {
                    zone,
                    accountZone: row.account.timezone,
                  })
                : t("ads.entityChange.schedule.zoneHint", { zone })}
            </p>
          </div>
        </form>
      )
    }
    if (step.name === "done") {
      return (
        <div className="flex flex-col gap-2">
          <p
            className="text-sm"
            data-outcome={step.result.outcome}
            role="status"
          >
            {resultText(step.result, details)}
          </p>
          {step.result.outcome === "updated" ? (
            <p className="text-muted-foreground text-xs">
              {t("ads.entityChange.schedule.waitHint")}
            </p>
          ) : null}
        </div>
      )
    }
    const { preview } = step
    if (preview.refused) {
      return (
        <Alert variant="destructive">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertDescription role="alert">
            {codeText(preview.refused, {
              ...details,
              seconds: preview.retryAfterSeconds ?? null,
            })}
          </AlertDescription>
        </Alert>
      )
    }
    if (preview.target === null) {
      return (
        <p className="text-sm" data-testid="change-summary">
          {t("ads.entityChange.result.unchanged")}
        </p>
      )
    }
    return (
      <p className="text-sm" data-testid="change-summary">
        {t(
          edge === "start"
            ? "ads.entityChange.schedule.summaryStart"
            : "ads.entityChange.schedule.summaryEnd",
          {
            current: timeText(preview.current),
            target: timeText(preview.target),
          },
        )}
      </p>
    )
  }

  const footer = () => {
    if (step.name === "edit") {
      return (
        <Button
          disabled={change.isPreviewing || typed === ""}
          form={`${inputId}-form`}
          type="submit"
        >
          {change.isPreviewing ? (
            <Loader2Icon aria-hidden="true" className="animate-spin" />
          ) : null}
          {t("ads.entityChange.dialog.check")}
        </Button>
      )
    }
    if (step.name === "done") {
      return (
        <>
          {step.result.outcome === "rejected" &&
          step.result.code !== "approvalRequired" ? (
            <Button
              onClick={() => setStep({ name: "edit" })}
              type="button"
              variant="outline"
            >
              {t("ads.entityChange.dialog.tryAgain")}
            </Button>
          ) : null}
          <Button onClick={() => onOpenChange(false)} type="button">
            {t("ads.entityChange.dialog.close")}
          </Button>
        </>
      )
    }
    const review = step
    return (
      <>
        <Button
          disabled={change.isUpdating}
          onClick={() => setStep({ name: "edit" })}
          type="button"
          variant="outline"
        >
          {t("ads.entityChange.dialog.back")}
        </Button>
        {review.preview.refused === null ? (
          <Button
            disabled={review.preview.previewToken === null || change.isUpdating}
            onClick={() => apply(review)}
            type="button"
          >
            {change.isUpdating ? (
              <Loader2Icon aria-hidden="true" className="animate-spin" />
            ) : null}
            {t("ads.entityChange.dialog.apply")}
          </Button>
        ) : null}
      </>
    )
  }

  return (
    <Dialog onOpenChange={onOpenChange} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t(
              edge === "start"
                ? "ads.entityChange.schedule.startTitle"
                : "ads.entityChange.schedule.endTitle",
            )}
          </DialogTitle>
          <DialogDescription>
            {t("ads.entityChange.dialog.description", {
              name: row.name ?? row.key,
              account: row.account.name ?? row.account.adAccountId,
            })}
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
