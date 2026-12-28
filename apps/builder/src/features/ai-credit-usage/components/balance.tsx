"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Progress } from "@chatbotx.io/ui/components/ui/progress"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useQuery } from "@tanstack/react-query"
import Link from "next/link"
import { useLocale, useTranslations } from "next-intl"
import { orpc } from "@/lib/orpc/query"
import {
  aiCreditProgress,
  formatAiCredit,
  formatExactAiCredit,
} from "../lib/format"

/** Mounted only on the signed-in account home, never the workspace sidebar. */
export function AiCreditBalance({ compact = false }: { compact?: boolean }) {
  const t = useTranslations()
  const locale = useLocale()
  const balance = useQuery({
    ...orpc.aiCreditUsageAPI.getBalance.queryOptions(),
    staleTime: 0,
    refetchOnWindowFocus: "always",
  })
  if (balance.isError) {
    return (
      <div className="text-xs" role="alert">
        <p>{t("aiCreditUsage.balanceError")}</p>
        <Button onClick={() => balance.refetch()} size="sm" variant="ghost">
          {t("aiCreditUsage.refresh")}
        </Button>
      </div>
    )
  }
  if (balance.isPending) {
    return (
      <p aria-busy="true" className="text-muted-foreground text-xs">
        {t("aiCreditUsage.loadingBalance")}
      </p>
    )
  }
  const quota = balance.data
  if (compact) {
    const progress = quota
      ? aiCreditProgress(quota.limit, quota.used)
      : { value: 0, over: false }
    return (
      <Link
        className="flex flex-col gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        href="/?tab=ai-credit"
        title={t("aiCreditUsage.quotaHint")}
      >
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="text-muted-foreground">
            {t("aiCreditUsage.title")}
          </span>
          <span
            className={cn(
              "text-end tabular-nums",
              progress.over && "text-destructive",
            )}
            title={
              quota
                ? `${formatExactAiCredit(quota.used, locale)} / ${formatExactAiCredit(quota.limit, locale)}`
                : undefined
            }
          >
            {quota
              ? `${formatAiCredit(quota.used, locale)} / ${formatAiCredit(quota.limit, locale)}`
              : t("aiCreditUsage.noQuota")}
          </span>
        </div>
        <Progress
          aria-label={t("aiCreditUsage.title")}
          value={progress.value}
        />
      </Link>
    )
  }
  return (
    <div className="rounded-lg border p-4">
      <p className="text-muted-foreground text-sm">
        {t("aiCreditUsage.balance")}
      </p>
      <p
        className={cn(
          "mt-1 font-semibold text-2xl tabular-nums",
          quota?.remaining.startsWith("-") && "text-destructive",
        )}
        title={quota ? formatExactAiCredit(quota.remaining, locale) : undefined}
      >
        {quota
          ? formatAiCredit(quota.remaining, locale)
          : t("aiCreditUsage.noQuota")}
      </p>
      {quota && (
        <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
          {[
            { label: t("aiCreditUsage.monthlyBalance"), part: quota.monthly },
            { label: t("aiCreditUsage.lifetimeBalance"), part: quota.lifetime },
          ].map(({ label, part }) => (
            <div key={label}>
              <dt className="text-muted-foreground text-xs">{label}</dt>
              <dd
                className={cn(
                  "tabular-nums",
                  part.remaining.startsWith("-") && "text-destructive",
                )}
                title={`${formatExactAiCredit(part.remaining, locale)} / ${formatExactAiCredit(part.limit, locale)}`}
              >
                {t("aiCreditUsage.balanceLeft", {
                  remaining: formatAiCredit(part.remaining, locale),
                  limit: formatAiCredit(part.limit, locale),
                })}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <p className="mt-2 text-muted-foreground text-xs">
        {t("aiCreditUsage.quotaHint")}
      </p>
      {quota?.remaining.startsWith("-") && (
        <p className="mt-2 text-destructive text-xs">
          {t("aiCreditUsage.overLimit")}
        </p>
      )}
    </div>
  )
}
