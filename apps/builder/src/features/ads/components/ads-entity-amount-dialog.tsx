"use client"

import type { CampaignTreeRow } from "@chatbotx.io/business/ads-campaign-tree/schema"
import {
  type EntityChange,
  type EntityChangeResult,
  NO_SPEND_CAP,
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
import {
  type AmountKind,
  BID_WARNING_KEYS,
  currencyDecimals,
  isTypedConfirmation,
  toAmountText,
  WARNING_KEYS,
} from "../lib/ads-entity-change"
import { formatMoney } from "../lib/format-ads-metric"
import { useEntityCodeText, useEntityResultText } from "./ads-entity-result"

type Step =
  | { name: "edit" }
  | { name: "review"; change: EntityChange; preview: PreviewChangeOutput }
  | { name: "done"; result: EntityChangeResult }

/** What the row holds now, as the list showed it: the amount and its currency. */
function currentOf(row: CampaignTreeRow, kind: AmountKind) {
  const settings = row.settings
  const amount = (() => {
    switch (kind) {
      case "spendCap":
        return settings?.spendCap ?? null
      case "bid":
        return settings?.bidAmount ?? null
      default:
        return settings?.dailyBudget ?? settings?.lifetimeBudget ?? null
    }
  })()
  return {
    amount,
    currency: settings?.budgetCurrency ?? row.account.currency,
    period: settings?.dailyBudget ? ("daily" as const) : ("lifetime" as const),
  }
}

/**
 * Change a budget or a campaign's spend cap in steps: type the amount, Check
 * (the network is read now and says what would happen), confirm a spend
 * warning by typing the amount, Apply, then the answer in words. A refusal
 * shows its reason and nothing can be applied.
 */
export function AdsEntityAmountDialog({
  kind,
  onOpenChange,
  row,
  workspaceId,
}: {
  kind: AmountKind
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
  const confirmId = useId()
  const current = currentOf(row, kind)
  const decimals = currencyDecimals(current.currency)
  const [step, setStep] = useState<Step>({ name: "edit" })
  const [typed, setTyped] = useState("")
  const [typedConfirm, setTypedConfirm] = useState("")
  const [message, setMessage] = useState<string | null>(null)
  const name = row.name ?? row.key
  const target = entityTargetOf(workspaceId, row)
  const money = (amount: string | null, currency: string | null) =>
    amount === null || amount === NO_SPEND_CAP
      ? t("ads.entityChange.dialog.noCap")
      : formatMoney(locale, Number(amount), currency)
  const periodText = (period: PreviewChangeOutput["period"]) =>
    period === "lifetime"
      ? t("ads.entityChange.dialog.lifetime")
      : t("ads.entityChange.dialog.daily")

  const summaryText = (
    removal: boolean,
    preview: PreviewChangeOutput,
    currency: string | null,
  ): string => {
    const amounts = {
      current: money(preview.current, currency),
      target: money(preview.target, currency),
    }
    if (removal) {
      return t("ads.entityChange.dialog.summaryRemove", amounts)
    }
    if (kind === "spendCap") {
      return t("ads.entityChange.dialog.summaryCap", amounts)
    }
    if (kind === "bid") {
      return t("ads.entityChange.dialog.summaryBid", amounts)
    }
    return t("ads.entityChange.dialog.summaryBudget", {
      ...amounts,
      period: periodText(preview.period),
    })
  }

  const check = async (next: EntityChange) => {
    setMessage(null)
    try {
      const preview = await change.preview(target, next)
      setTypedConfirm("")
      setStep({ name: "review", change: next, preview })
    } catch {
      setMessage(t("ads.entityChange.failed"))
    }
  }

  const submitAmount = () => {
    const amount = toAmountText(typed)
    if (amount === null) {
      setMessage(t("ads.entityChange.dialog.invalidInput"))
      return
    }
    check({ kind, amount })
  }

  const apply = async (review: Extract<Step, { name: "review" }>) => {
    const { preview } = review
    setMessage(null)
    try {
      const { result } = await change.update({
        ...target,
        change: review.change,
        expected: preview.current ?? NO_SPEND_CAP,
        previewToken: preview.previewToken ?? undefined,
        confirmSpend: preview.warnings.length > 0 ? true : undefined,
      })
      setStep({ name: "done", result })
    } catch {
      setMessage(t("ads.entityChange.failed"))
    }
  }

  const isRemoval = (candidate: EntityChange) =>
    candidate.kind === "removeSpendCap"
  const titles = {
    budget: t("ads.entityChange.dialog.budgetTitle"),
    spendCap: t("ads.entityChange.dialog.spendCapTitle"),
    bid: t("ads.entityChange.dialog.bidTitle"),
  } as const satisfies Record<AmountKind, string>
  const title = titles[kind]

  const currentText = () => {
    const amount = money(current.amount, current.currency)
    switch (kind) {
      case "budget":
        return t("ads.entityChange.dialog.currentBudget", {
          amount,
          period: periodText(current.period),
        })
      case "bid":
        return t("ads.entityChange.dialog.currentBid", { amount })
      default:
        return t("ads.entityChange.dialog.currentCap", { amount })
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
            submitAmount()
          }}
        >
          <p className="text-sm">{currentText()}</p>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={inputId}>
              {t("ads.entityChange.dialog.newAmount", {
                currency: current.currency ?? "",
              })}
            </Label>
            <Input
              aria-describedby={`${inputId}-hint`}
              aria-invalid={message ? true : undefined}
              id={inputId}
              inputMode="decimal"
              onChange={(event) => {
                setTyped(event.target.value)
                setMessage(null)
              }}
              value={typed}
            />
            <p className="text-muted-foreground text-xs" id={`${inputId}-hint`}>
              {t("ads.entityChange.dialog.decimalsHint", { decimals })}
            </p>
          </div>
        </form>
      )
    }
    if (step.name === "done") {
      return (
        <p className="text-sm" data-outcome={step.result.outcome} role="status">
          {resultText(step.result, {
            currency: current.currency,
            decimals,
            minimumBudget: null,
          })}
        </p>
      )
    }
    const { preview } = step
    const currency = preview.currency ?? current.currency
    if (preview.refused) {
      return (
        <Alert variant="destructive">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertDescription role="alert">
            {codeText(preview.refused, {
              currency,
              decimals,
              minimumBudget: preview.minimumBudget,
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
    const removal = isRemoval(step.change)
    const confirmWith = removal ? preview.current : preview.target
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm" data-testid="change-summary">
          {summaryText(removal, preview, currency)}
        </p>
        {preview.warnings.map((warning) => (
          <Alert key={warning} variant="warning">
            <TriangleAlertIcon aria-hidden="true" />
            <AlertDescription>
              {t(
                kind === "bid"
                  ? BID_WARNING_KEYS[warning]
                  : WARNING_KEYS[warning],
              )}
            </AlertDescription>
          </Alert>
        ))}
        {preview.warnings.length > 0 && confirmWith !== null ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={confirmId}>
              {t("ads.entityChange.dialog.typeToConfirm", {
                amount: confirmWith,
              })}
            </Label>
            <Input
              autoComplete="off"
              id={confirmId}
              inputMode="decimal"
              onChange={(event) => setTypedConfirm(event.target.value)}
              value={typedConfirm}
            />
          </div>
        ) : null}
      </div>
    )
  }

  const footer = () => {
    if (step.name === "edit") {
      return (
        <>
          {kind === "spendCap" && current.amount !== null ? (
            <Button
              disabled={change.isPreviewing}
              onClick={() => check({ kind: "removeSpendCap" })}
              type="button"
              variant="outline"
            >
              {t("ads.entityChange.dialog.removeCap")}
            </Button>
          ) : null}
          <Button
            disabled={change.isPreviewing || typed.trim() === ""}
            form={`${inputId}-form`}
            type="submit"
          >
            {change.isPreviewing ? (
              <Loader2Icon aria-hidden="true" className="animate-spin" />
            ) : null}
            {kind === "spendCap"
              ? t("ads.entityChange.dialog.setCap")
              : t("ads.entityChange.dialog.check")}
          </Button>
        </>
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
    const { preview } = review
    const needsTyping = preview.warnings.length > 0
    const confirmWith = isRemoval(review.change)
      ? preview.current
      : preview.target
    const canApply =
      preview.refused === null &&
      preview.previewToken !== null &&
      !change.isUpdating &&
      (!needsTyping || isTypedConfirmation(typedConfirm, confirmWith))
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
        {preview.refused === null ? (
          <Button
            disabled={!canApply}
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
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {t("ads.entityChange.dialog.description", {
              name,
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
