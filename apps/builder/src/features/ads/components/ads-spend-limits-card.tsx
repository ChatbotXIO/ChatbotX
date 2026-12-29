"use client"

import type { SpendGuardRails } from "@chatbotx.io/business/ads-entity-management/entity-change-schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2Icon, PlusIcon, Trash2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import {
  type SpendGuardDraftError,
  spendGuardInputOf,
} from "../lib/ads-entity-change"

type DraftRow = { id: number; currency: string; amount: string }

const ERROR_KEYS = {
  invalidRatio: "ads.spendLimits.error.invalidRatio",
  invalidCurrency: "ads.spendLimits.error.invalidCurrency",
  invalidMaximum: "ads.spendLimits.error.invalidMaximum",
  duplicateCurrency: "ads.spendLimits.error.duplicateCurrency",
} as const satisfies Record<SpendGuardDraftError, string>

/** The form of the saved limits; it starts from what is saved and keeps what the person types until saved. */
function SpendLimitsForm({
  saved,
  workspaceId,
}: {
  saved: SpendGuardRails
  workspaceId: string
}) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const ratioId = useId()
  const errorId = useId()
  const [nextRowId, setNextRowId] = useState(Object.keys(saved.maximums).length)
  const [ratio, setRatio] = useState(
    saved.isDefaultRatio ? "" : saved.warningRatio,
  )
  const [rows, setRows] = useState<DraftRow[]>(
    Object.entries(saved.maximums).map(([currency, amount], index) => ({
      id: index,
      currency,
      amount,
    })),
  )
  const [error, setError] = useState<SpendGuardDraftError | null>(null)
  const save = useMutation(
    orpc.adsAPI.setSpendGuardRails.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries({
          queryKey: orpc.adsAPI.getSpendGuardRails.key(),
        })
        toast.success(t("ads.spendLimits.saved"))
      },
      onError: () => toast.error(t("ads.spendLimits.saveFailed")),
    }),
  )
  const updateRow = (id: number, patch: Partial<DraftRow>) =>
    setRows((current) =>
      current.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    )

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault()
        const input = spendGuardInputOf(saved, {
          warningRatio: ratio,
          maximums: rows,
        })
        if (!input.ok) {
          setError(input.error)
          return
        }
        setError(null)
        save.mutate({ workspaceId, ...input.value })
      }}
    >
      <div className="flex max-w-xs flex-col gap-1.5">
        <Label htmlFor={ratioId}>{t("ads.spendLimits.ratioLabel")}</Label>
        <Input
          id={ratioId}
          inputMode="decimal"
          onChange={(event) => setRatio(event.target.value)}
          placeholder="2"
          value={ratio}
        />
        <p className="text-muted-foreground text-xs">
          {t("ads.spendLimits.ratioHint")}
        </p>
      </div>
      <fieldset className="flex flex-col gap-3">
        <legend className="font-medium text-sm">
          {t("ads.spendLimits.maximumsLabel")}
        </legend>
        <p className="text-muted-foreground text-xs">
          {t("ads.spendLimits.maximumsHint")}
        </p>
        {rows.map((row) => (
          <div className="flex flex-wrap items-end gap-2" key={row.id}>
            <div className="flex w-24 flex-col gap-1.5">
              <Label htmlFor={`${ratioId}-c-${row.id}`}>
                {t("ads.spendLimits.currency")}
              </Label>
              <Input
                autoCapitalize="characters"
                id={`${ratioId}-c-${row.id}`}
                maxLength={3}
                onChange={(event) =>
                  updateRow(row.id, {
                    currency: event.target.value.toUpperCase(),
                  })
                }
                placeholder="USD"
                value={row.currency}
              />
            </div>
            <div className="flex min-w-32 flex-1 flex-col gap-1.5 sm:max-w-48">
              <Label htmlFor={`${ratioId}-a-${row.id}`}>
                {t("ads.spendLimits.amount")}
              </Label>
              <Input
                id={`${ratioId}-a-${row.id}`}
                inputMode="decimal"
                onChange={(event) =>
                  updateRow(row.id, { amount: event.target.value })
                }
                value={row.amount}
              />
            </div>
            <Button
              aria-label={t("ads.spendLimits.removeRow", {
                currency: row.currency || "?",
              })}
              onClick={() =>
                setRows((current) =>
                  current.filter((item) => item.id !== row.id),
                )
              }
              size="icon"
              type="button"
              variant="ghost"
            >
              <Trash2Icon aria-hidden="true" />
            </Button>
          </div>
        ))}
        <div>
          <Button
            onClick={() => {
              setRows((current) => [
                ...current,
                { id: nextRowId, currency: "", amount: "" },
              ])
              setNextRowId((id) => id + 1)
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            <PlusIcon aria-hidden="true" />
            {t("ads.spendLimits.addRow")}
          </Button>
        </div>
      </fieldset>
      {error ? (
        <p className="text-destructive text-sm" id={errorId} role="alert">
          {t(ERROR_KEYS[error])}
        </p>
      ) : null}
      <div>
        <Button disabled={save.isPending} type="submit">
          {save.isPending ? (
            <Loader2Icon aria-hidden="true" className="animate-spin" />
          ) : null}
          {t("ads.spendLimits.save")}
        </Button>
      </div>
    </form>
  )
}

/**
 * The workspace's spend limits, for its super admin only (the page does not
 * draw the card for anyone else; the API refuses them too): when a budget
 * change needs a typed confirmation, and the largest daily budget per
 * currency that nobody can go past.
 */
export function AdsSpendLimitsCard({ workspaceId }: { workspaceId: string }) {
  const t = useTranslations()
  const query = useQuery(
    orpc.adsAPI.getSpendGuardRails.queryOptions({
      input: { workspaceId },
      retry: 1,
    }),
  )
  const body = () => {
    if (query.isError) {
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm" role="alert">
            {t("ads.spendLimits.loadFailed")}
          </span>
          <Button
            onClick={() => query.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("ads.time.error.retry")}
          </Button>
        </div>
      )
    }
    if (!query.data) {
      return (
        <div aria-busy="true" className="flex flex-col gap-3">
          <Skeleton className="h-9 w-40" />
          <Skeleton className="h-9 w-full max-w-md" />
        </div>
      )
    }
    return <SpendLimitsForm saved={query.data} workspaceId={workspaceId} />
  }
  return (
    <Card data-testid="spend-limits-card">
      <CardHeader>
        <CardTitle>{t("ads.spendLimits.title")}</CardTitle>
        <CardDescription>{t("ads.spendLimits.description")}</CardDescription>
      </CardHeader>
      <CardContent>{body()}</CardContent>
    </Card>
  )
}
