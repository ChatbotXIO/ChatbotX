"use client"

import type { PlatformAiTransactionRow } from "@chatbotx.io/business/ai-platform"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { Loader2Icon } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import {
  listAiPlatformTransactionsAction,
  summarizeAiPlatformTransactionsAction,
} from "../../actions/transactions.action"
import {
  formatCredits,
  transactionStatusKeys,
  transactionTime,
} from "../../lib/transaction-format"
import type {
  AiPlatformScopeKind,
  ListAiPlatformTransactionsInput,
  SummarizeAiPlatformTransactionsInput,
} from "../../schema/action"
import { TransactionSheet } from "./transaction-sheet"
import { UsageSummary } from "./usage-summary"

export function Transactions({
  scopeKind,
  input,
}: {
  scopeKind: AiPlatformScopeKind
  input: SummarizeAiPlatformTransactionsInput
}) {
  const t = useTranslations()
  const locale = useLocale()
  const [rows, setRows] = useState<PlatformAiTransactionRow[]>([])
  const [cursor, setCursor] =
    useState<ListAiPlatformTransactionsInput["cursor"]>()
  const [callId, setCallId] = useState<string>()
  const onError = ({ error }: { error: { serverError?: string } }) => {
    toast.error(error.serverError ?? t("aiPlatform.errors.generic"))
  }
  const list = useAction(
    listAiPlatformTransactionsAction.bind(null, scopeKind),
    {
      onSuccess: ({ data }) => {
        if (data) {
          setRows((current) =>
            cursor ? [...current, ...data.rows] : data.rows,
          )
          setCursor(data.nextCursor)
        }
      },
      onError,
    },
  )
  const summary = useAction(
    summarizeAiPlatformTransactionsAction.bind(null, scopeKind),
    { onError },
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: parent keys by applied filters
  useEffect(() => {
    list.execute(input)
  }, [])

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <form
          className="flex grow gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            const id = new FormData(event.currentTarget)
              .get("callId")
              ?.toString()
              .trim()
            if (id) {
              setCallId(id)
            }
          }}
        >
          <Input
            aria-label={t("aiPlatform.transactions.id")}
            className="max-w-sm"
            maxLength={512}
            name="callId"
            placeholder={t("aiPlatform.transactions.id")}
            required
          />
          <Button type="submit" variant="outline">
            {t("actions.search")}
          </Button>
        </form>
        <Button
          disabled={summary.isPending}
          onClick={() => summary.execute(input)}
          variant="outline"
        >
          {summary.isPending && <Loader2Icon className="size-4 animate-spin" />}
          {t("aiPlatform.transactions.viewSummary")}
        </Button>
      </div>
      {summary.result.data && <UsageSummary totals={summary.result.data} />}
      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("fields.createdAt.label")}</TableHead>
              <TableHead>{t("aiPlatform.usage.workspace")}</TableHead>
              <TableHead>{t("aiPlatform.transactions.feature")}</TableHead>
              <TableHead>{t("fields.model.label")}</TableHead>
              <TableHead className="text-end">
                {t("aiPlatform.usage.kpi.credits")}
              </TableHead>
              <TableHead>{t("fields.status.label")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 && (
              <TableRow>
                <TableCell
                  className="py-8 text-center text-muted-foreground"
                  colSpan={6}
                >
                  {list.isPending ? (
                    <Loader2Icon className="mx-auto size-4 animate-spin" />
                  ) : (
                    t("aiPlatform.usage.empty")
                  )}
                </TableCell>
              </TableRow>
            )}
            {rows.map((row) => (
              <TableRow key={row.callId}>
                <TableCell>
                  <Button
                    className="h-auto p-0 tabular-nums"
                    onClick={() => setCallId(row.callId)}
                    variant="link"
                  >
                    {transactionTime(locale, row.createdAt)}
                  </Button>
                </TableCell>
                <TableCell className="font-mono text-xs">
                  {row.workspaceId}
                </TableCell>
                <TableCell>{row.feature}</TableCell>
                <TableCell className="font-mono text-xs">{row.model}</TableCell>
                <TableCell className="text-end tabular-nums">
                  {row.free && (
                    <Badge className="me-2" variant="outline">
                      {t("billing.plan.free")}
                    </Badge>
                  )}
                  {formatCredits(locale, row.creditsCharged)}
                </TableCell>
                <TableCell>
                  <Badge
                    variant={
                      row.status === "failed" ? "destructive" : "secondary"
                    }
                  >
                    {t(transactionStatusKeys[row.status])}
                  </Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {cursor && (
        <Button
          className="self-center"
          disabled={list.isPending}
          onClick={() => list.execute({ ...input, cursor })}
          variant="outline"
        >
          {list.isPending && <Loader2Icon className="size-4 animate-spin" />}
          {t("aiPlatform.usage.loadMore")}
        </Button>
      )}
      {callId && (
        <TransactionSheet
          callId={callId}
          key={callId}
          onClose={() => setCallId(undefined)}
          scopeKind={scopeKind}
        />
      )}
    </>
  )
}
