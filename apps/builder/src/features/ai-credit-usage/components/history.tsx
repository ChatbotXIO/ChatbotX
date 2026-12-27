"use client"

import type {
  AiCreditUsageQuery,
  AiCreditUsageRow,
} from "@chatbotx.io/business/ai-platform/client"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@chatbotx.io/ui/components/ui/sheet"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { useQuery } from "@tanstack/react-query"
import { useLocale, useTranslations } from "next-intl"
import { orpc } from "@/lib/orpc/query"
import { useAiCreditFeatureLabel } from "../lib/features"
import { aiCreditStatusKeys, formatAiCredit } from "../lib/format"

export function AiCreditHistory({
  rows,
  onSelect,
}: {
  rows: AiCreditUsageRow[]
  onSelect: (callId: string) => void
}) {
  const t = useTranslations()
  const locale = useLocale()
  const featureLabel = useAiCreditFeatureLabel()
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("aiCreditUsage.createdAt")}</TableHead>
          <TableHead>{t("aiCreditUsage.workspace")}</TableHead>
          <TableHead>{t("aiCreditUsage.feature")}</TableHead>
          <TableHead>{t("aiCreditUsage.status")}</TableHead>
          <TableHead className="text-end">
            {t("aiCreditUsage.credits")}
          </TableHead>
          <TableHead>{t("aiCreditUsage.details")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.callId}>
            <TableCell className="whitespace-nowrap text-xs">
              {row.createdAt.replace("T", " ").replace("Z", " UTC")}
            </TableCell>
            <TableCell
              className="max-w-40 truncate"
              title={row.workspaceName ?? row.workspaceId}
            >
              {row.workspaceName ??
                `${t("aiCreditUsage.unavailableWorkspace")} (${row.workspaceId})`}
            </TableCell>
            <TableCell>{featureLabel(row.feature)}</TableCell>
            <TableCell>
              <Badge variant="outline">
                {t(aiCreditStatusKeys[row.status])}
              </Badge>
              {row.status === "settled" && Number(row.creditsCharged) === 0 && (
                <span className="ms-2 text-muted-foreground text-xs">
                  {t("aiCreditUsage.free")}
                </span>
              )}
            </TableCell>
            <TableCell className="text-end tabular-nums">
              {row.creditsCharged === null
                ? t("aiCreditUsage.unsettled")
                : formatAiCredit(row.creditsCharged, locale)}
            </TableCell>
            <TableCell>
              <Button
                aria-label={t("aiCreditUsage.openDetails", { id: row.callId })}
                onClick={() => onSelect(row.callId)}
                size="sm"
                variant="ghost"
              >
                {t("aiCreditUsage.details")}
              </Button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

export function AiCreditDetail({
  query,
  callId,
  onClose,
}: {
  query: AiCreditUsageQuery
  callId: string
  onClose: () => void
}) {
  const t = useTranslations()
  const locale = useLocale()
  const featureLabel = useAiCreditFeatureLabel()
  const input = { ...query, callId }
  const detail = useQuery(
    orpc.aiCreditUsageAPI.getTransaction.queryOptions({ input }),
  )
  const row = detail.data
  return (
    <Sheet
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
      open
    >
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{t("aiCreditUsage.details")}</SheetTitle>
          <SheetDescription>{t("aiCreditUsage.semantics")}</SheetDescription>
        </SheetHeader>
        <div className="px-4 pb-4">
          {detail.isPending && <p aria-busy="true">{t("actions.loading")}</p>}
          {detail.isError && (
            <div role="alert">
              <p>{t("aiCreditUsage.loadError")}</p>
              <Button onClick={() => detail.refetch()} variant="outline">
                {t("aiCreditUsage.refresh")}
              </Button>
            </div>
          )}
          {!(detail.isPending || detail.isError || row) && (
            <p>{t("aiCreditUsage.notFound")}</p>
          )}
          {row && !detail.isError && (
            <dl className="grid gap-4 break-words text-sm">
              {[
                [t("aiCreditUsage.callId"), row.callId],
                [
                  t("aiCreditUsage.workspace"),
                  row.workspaceName ??
                    `${t("aiCreditUsage.unavailableWorkspace")} (${row.workspaceId})`,
                ],
                [t("aiCreditUsage.feature"), featureLabel(row.feature)],
                [t("aiCreditUsage.status"), t(aiCreditStatusKeys[row.status])],
                [
                  t("aiCreditUsage.createdAt"),
                  row.createdAt.replace("T", " ").replace("Z", " UTC"),
                ],
                [
                  t("aiCreditUsage.completedAt"),
                  row.completedAt?.replace("T", " ").replace("Z", " UTC") ??
                    t("aiCreditUsage.unsettled"),
                ],
                [
                  t("aiCreditUsage.credits"),
                  row.creditsCharged === null
                    ? t("aiCreditUsage.unsettled")
                    : formatAiCredit(row.creditsCharged, locale),
                ],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="mt-1 font-medium">{value}</dd>
                </div>
              ))}
              <p className="text-muted-foreground text-xs">
                {t("aiCreditUsage.noSourceSplit")}
              </p>
            </dl>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
