"use client"

import { aiProviderLabels } from "@chatbotx.io/ai/models"
import type { PlatformAiTransactionDetail } from "@chatbotx.io/business/ai-platform"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@chatbotx.io/ui/components/ui/sheet"
import { CopyIcon, Loader2Icon } from "lucide-react"
import { useFormatter, useLocale, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { type ReactNode, useEffect } from "react"
import { toast } from "sonner"
import { useCopyToClipboard } from "usehooks-ts"
import { findAiPlatformTransactionAction } from "../../actions/transactions.action"
import {
  formatCredits,
  formatMicroUsd,
  transactionStatusKeys,
  transactionTime,
} from "../../lib/transaction-format"
import type { AiPlatformScopeKind } from "../../schema/action"

export function TransactionSheet({
  scopeKind,
  callId,
  onClose,
}: {
  scopeKind: AiPlatformScopeKind
  callId: string
  onClose: () => void
}) {
  const t = useTranslations()
  const [, copy] = useCopyToClipboard()
  const detail = useAction(
    findAiPlatformTransactionAction.bind(null, scopeKind),
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: sheet keyed by transaction and scope
  useEffect(() => {
    detail.execute({ callId })
  }, [])
  const copyId = async () => {
    if (await copy(callId)) {
      toast.success(t("messages.copiedToClipboard"))
    } else {
      toast.error(t("messages.copyFailed"))
    }
  }

  return (
    <Sheet
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
      open
    >
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{t("aiPlatform.transactions.id")}</SheetTitle>
          <div className="flex items-center gap-2">
            <code className="break-all text-xs">{callId}</code>
            <Button
              aria-label={t("actions.copyId")}
              onClick={copyId}
              size="icon"
              variant="ghost"
            >
              <CopyIcon />
            </Button>
          </div>
        </SheetHeader>
        {detail.result.data && <TransactionDetails row={detail.result.data} />}
        {detail.result.data === null && (
          <p className="px-4 text-sm">
            {t("aiPlatform.transactions.notFound")}
          </p>
        )}
        {detail.hasErrored && (
          <p className="px-4 text-destructive text-sm" role="alert">
            {detail.result.serverError ?? t("aiPlatform.errors.generic")}
          </p>
        )}
        {detail.isPending && (
          <Loader2Icon className="mx-auto size-5 animate-spin" />
        )}
      </SheetContent>
    </Sheet>
  )
}

function Field({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(7rem,2fr)_3fr] gap-3 border-t py-2.5">
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="wrap-anywhere text-end tabular-nums">{children ?? "—"}</dd>
    </div>
  )
}

const outcomeKeys = {
  completed: "fields.status.completed",
  failed: "fields.status.failed",
  error: "fields.status.error",
  cancelled: "broadcasts.status.cancelled",
  timeout: "aiPlatform.transactions.outcomes.timeout",
  admissionTimeout: "aiPlatform.transactions.outcomes.timeout",
  sent: "fields.emailTopicSent.label",
  stored: "aiPlatform.transactions.outcomes.stored",
  aborted: "aiPlatform.transactions.outcomes.interrupted",
  interrupted: "aiPlatform.transactions.outcomes.interrupted",
  filtered: "aiPlatform.transactions.outcomes.filtered",
  empty: "aiPlatform.transactions.outcomes.empty",
  operationFailed: "aiPlatform.transactions.outcomes.operationFailed",
  sendFailed: "aiPlatform.transactions.outcomes.sendFailed",
  notStored: "aiPlatform.transactions.outcomes.notStored",
  invalidVector: "aiPlatform.transactions.outcomes.invalidVector",
  settlementFailed: "aiPlatform.transactions.outcomes.settlementFailed",
  missingUsage: "aiPlatform.transactions.outcomes.missingUsage",
  numericOverflow: "aiPlatform.transactions.outcomes.numericOverflow",
  evidenceUnavailable: "aiPlatform.transactions.outcomes.evidenceUnavailable",
  job: "aiPlatform.transactions.outcomes.job",
} as const

function Outcome({ code }: { code: string | null }) {
  const t = useTranslations()
  if (!code) {
    return "—"
  }
  const key = Object.hasOwn(outcomeKeys, code)
    ? outcomeKeys[code as keyof typeof outcomeKeys]
    : "condition.unknownValue"
  return (
    <>
      {t(key)}
      <code className="block text-muted-foreground text-xs" dir="ltr">
        {code}
      </code>
    </>
  )
}

function TransactionDetails({ row }: { row: PlatformAiTransactionDetail }) {
  const t = useTranslations()
  const locale = useLocale()
  const format = useFormatter()
  const { pricing, usage } = row
  const tokens = (value: number | undefined) =>
    value === undefined ? "—" : format.number(value)
  return (
    <dl className="px-4 pb-4 text-sm">
      <Field name={t("fields.status.label")}>
        {t(transactionStatusKeys[row.status])}
      </Field>
      {row.status === "failed" && (
        <Field name={t("aiPlatform.transactions.failure")}>
          <Outcome code={row.failureReason} />
        </Field>
      )}
      <Field name={t("actions.billing")}>
        {row.free ? t("billing.plan.free") : t("aiPlatform.transactions.paid")}
      </Field>
      <Field name={t("aiPlatform.usage.kpi.credits")}>
        {formatCredits(locale, row.creditsCharged)}
      </Field>
      <Field name={t("aiPlatform.transactions.cost")}>
        {formatMicroUsd(locale, row.costMicroUsd)}
      </Field>
      <Field name={t("fields.createdAt.label")}>
        {transactionTime(locale, row.createdAt)}
      </Field>
      {row.completedAt && (
        <Field name={t("fields.completed.label")}>
          {transactionTime(locale, row.completedAt)}
        </Field>
      )}
      <Field name={t("aiPlatform.usage.workspaceId")}>{row.workspaceId}</Field>
      <Field name={t("platformAdmin.workspaces.owner")}>
        {row.ownerEmail && <div>{row.ownerEmail}</div>}
        {row.ownerId}
      </Field>
      <Field name={t("aiPlatform.transactions.keyOwner")}>
        {row.keyOwnerId ?? t("aiPlatform.title")}
      </Field>
      <Field name={t("aiPlatform.transactions.feature")}>{row.feature}</Field>
      <Field name={t("aiPlatform.usage.provider")}>
        {aiProviderLabels[row.provider]}
      </Field>
      <Field name={t("aiPlatform.models.addId")}>{row.model}</Field>
      <Field name={t("aiPlatform.models.addKey")}>{row.providerModelId}</Field>
      {row.responseModel && (
        <Field name={t("aiPlatform.transactions.responseModel")}>
          {row.responseModel}
        </Field>
      )}
      <Field name={t("aiPlatform.transactions.providerOutcome")}>
        <Outcome code={row.providerOutcome} />
      </Field>
      <Field name={t("aiPlatform.transactions.businessOutcome")}>
        <Outcome code={row.businessOutcome} />
      </Field>
      {row.finishReason && (
        <Field name={t("aiPlatform.transactions.finish")}>
          {row.finishReason}
        </Field>
      )}
      <Field name={t("aiPlatform.markup.label")}>
        {format.number(row.markupBps / 100)}
      </Field>
      {pricing.type === "perCall" && (
        <>
          <Field name={t("aiPlatform.models.unitPerCall")}>
            {formatMicroUsd(locale, String(pricing.microUsdPerCall))}
          </Field>
          <Field name={t("aiPlatform.usage.calls")}>
            {row.providerOutcome === "completed" ? format.number(1) : null}
          </Field>
        </>
      )}
      {pricing.type === "perMinute" && (
        <>
          <Field name={t("aiPlatform.models.unitPerMinute")}>
            {formatMicroUsd(locale, String(pricing.microUsdPerMinute))}
          </Field>
          <Field name={t("aiPlatform.transactions.audio")}>
            {tokens(usage?.audioDurationMs)}
          </Field>
        </>
      )}
      {(pricing.type === "embedding" || pricing.type === "token") && (
        <>
          <Field
            name={`${t("aiPlatform.models.costIn")} · ${t("aiPlatform.models.unitPer1M")}`}
          >
            {formatMicroUsd(locale, String(pricing.inputMicroUsdPer1M))}
          </Field>
          {pricing.type === "token" && (
            <Field
              name={`${t("aiPlatform.models.costOut")} · ${t("aiPlatform.models.unitPer1M")}`}
            >
              {formatMicroUsd(locale, String(pricing.outputMicroUsdPer1M))}
            </Field>
          )}
          <Field name={t("aiPlatform.usage.inputTokens")}>
            {tokens(usage?.inputTokens)}
          </Field>
          {pricing.type === "token" && (
            <Field name={t("aiPlatform.usage.outputTokens")}>
              {tokens(usage?.outputTokens)}
            </Field>
          )}
          {usage?.cacheRead !== undefined && (
            <Field name={t("aiPlatform.transactions.cacheRead")}>
              {tokens(usage.cacheRead)}
            </Field>
          )}
          {usage?.cacheWrite !== undefined && (
            <Field name={t("aiPlatform.transactions.cacheWrite")}>
              {tokens(usage.cacheWrite)}
            </Field>
          )}
          {usage?.cacheWrite5m !== undefined && (
            <Field
              name={`${t("aiPlatform.transactions.cacheWrite")} · ${format.number(5, { style: "unit", unit: "minute" })}`}
            >
              {tokens(usage.cacheWrite5m)}
            </Field>
          )}
          {usage?.cacheWrite1h !== undefined && (
            <Field
              name={`${t("aiPlatform.transactions.cacheWrite")} · ${format.number(1, { style: "unit", unit: "hour" })}`}
            >
              {tokens(usage.cacheWrite1h)}
            </Field>
          )}
        </>
      )}
      <Field name={t("aiPlatform.transactions.runId")}>{row.runId}</Field>
      <Field name={t("aiPlatform.transactions.step")}>
        {format.number(row.stepIndex)}
      </Field>
      <Field name={t("aiPlatform.transactions.attempt")}>
        {format.number(row.attempt)}
      </Field>
      {row.retrySource && (
        <Field name={t("fields.source.label")}>
          <Outcome code={row.retrySource} />
        </Field>
      )}
      {row.jobId && (
        <Field name={t("aiPlatform.transactions.jobId")}>{row.jobId}</Field>
      )}
      {row.conversationId && (
        <Field name={t("aiPlatform.transactions.conversationId")}>
          {row.conversationId}
        </Field>
      )}
      {row.providerRequestId && (
        <Field name={t("aiPlatform.transactions.requestId")}>
          {row.providerRequestId}
        </Field>
      )}
    </dl>
  )
}
