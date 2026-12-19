"use client"

import type { PlatformAiPriceSuggestions } from "@chatbotx.io/business/ai-platform/client"
import type {
  PlatformAiPricing,
  PlatformAiProvider,
} from "@chatbotx.io/database/partials"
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { DownloadIcon, InfoIcon, Loader2Icon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { suggestAiPlatformPricesAction } from "../../actions/suggest-prices.action"
import {
  type ModelPriceDraft,
  type PricePreview,
  pricePreviewFor,
} from "../../lib/price-preview"
import { microToUsd, usdToMicro } from "../../lib/usd"
import type { AiPlatformScopeKind } from "../../schema/action"
import { ReferenceRates } from "./reference-rates"

type Draft = ModelPriceDraft & { label: string; providerModel?: string }

function PriceHint({ hint }: { hint: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            aria-label={hint}
            className="mt-0.5 shrink-0 text-muted-foreground"
            type="button"
          />
        }
      >
        <InfoIcon className="size-3.5" />
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  )
}

export function PriceSuggestionsDialog({
  scopeKind,
  provider,
  rows,
  onApply,
}: {
  scopeKind: AiPlatformScopeKind
  provider: PlatformAiProvider
  rows: Draft[]
  onApply: (previews: PricePreview[], selected: ReadonlySet<string>) => void
}) {
  const t = useTranslations()
  const format = useFormatter()
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState<PlatformAiPriceSuggestions>()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string>()
  const lookup = useAction(
    suggestAiPlatformPricesAction.bind(null, scopeKind),
    {
      onSuccess: ({ data }) => {
        if (!data) {
          return
        }
        setResult(data)
        const suggestions = new Map(
          data.models.map((model) => [model.model, model]),
        )
        setSelected(
          new Set(
            rows
              .filter(
                (row) =>
                  pricePreviewFor(row, suggestions.get(row.model))
                    .selectedByDefault,
              )
              .map((row) => row.model),
          ),
        )
      },
      onError: ({ error: actionError }) =>
        setError(
          actionError.serverError ??
            t("aiPlatform.priceSuggestions.loadFailed"),
        ),
    },
  )
  const suggestions = new Map(
    result?.models.map((model) => [model.model, model]),
  )
  const previews = rows.map((row) =>
    pricePreviewFor(row, suggestions.get(row.model)),
  )
  const selectable = previews.filter(
    (preview) => preview.pricing && preview.status !== "same",
  )
  const selectedCount = selectable.filter((preview) =>
    selected.has(preview.model),
  ).length
  const bulk = selectable.filter((preview) => !preview.requiresUnitReview)
  const allSelected =
    bulk.length > 0 && bulk.every((preview) => selected.has(preview.model))

  const newPrice = (pricing: PlatformAiPricing) => {
    const usd = (micro: number) =>
      format.number(Number(microToUsd(micro)), {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 6,
      })
    switch (pricing.type) {
      case "token":
        return t("aiPlatform.priceSuggestions.tokenPrice", {
          input: usd(pricing.inputMicroUsdPer1M),
          output: usd(pricing.outputMicroUsdPer1M),
        })
      case "embedding":
        return t("aiPlatform.priceSuggestions.embeddingPrice", {
          input: usd(pricing.inputMicroUsdPer1M),
        })
      case "perMinute":
        return t("aiPlatform.priceSuggestions.minutePrice", {
          price: usd(pricing.microUsdPerMinute),
        })
      default:
        return t("aiPlatform.priceSuggestions.callPrice", {
          price: usd(pricing.microUsdPerCall),
        })
    }
  }

  const currentPrice = (row: Draft, pricing: PlatformAiPricing | null) => {
    const value = (entered: string, expected: number | undefined) => (
      <span
        className={
          expected !== undefined &&
          entered.trim() !== "" &&
          usdToMicro(entered) !== expected
            ? "text-destructive"
            : undefined
        }
      >
        {entered.trim() || "—"}
      </span>
    )
    const input = value(
      row.input,
      pricing && "inputMicroUsdPer1M" in pricing
        ? pricing.inputMicroUsdPer1M
        : undefined,
    )
    if (row.embedding) {
      return input
    }
    if (row.type === "perMinute") {
      return (
        <>
          {value(
            row.perCall,
            pricing?.type === "perMinute"
              ? pricing.microUsdPerMinute
              : undefined,
          )}{" "}
          {t("aiPlatform.models.unitPerMinute")}
        </>
      )
    }
    if (row.type === "perCall") {
      return value(
        row.perCall,
        pricing?.type === "perCall" ? pricing.microUsdPerCall : undefined,
      )
    }
    return (
      <>
        {input}
        {" / "}
        {value(
          row.output,
          pricing?.type === "token" ? pricing.outputMicroUsdPer1M : undefined,
        )}
      </>
    )
  }

  const load = () => {
    setResult(undefined)
    setSelected(new Set())
    setError(undefined)
    const overrides = Object.fromEntries(
      rows
        .filter((row) => row.providerModel !== undefined)
        .map((row) => [
          row.model,
          { name: row.label, key: row.providerModel ?? row.model },
        ]),
    )
    lookup.execute({
      provider,
      ...(Object.keys(overrides).length ? { modelOverrides: overrides } : {}),
    })
  }

  return (
    <>
      <Button
        disabled={lookup.isPending}
        onClick={() => {
          setOpen(true)
          load()
        }}
        size="sm"
        type="button"
        variant="outline"
      >
        <DownloadIcon className="size-4" />
        {t("aiPlatform.priceSuggestions.trigger")}
      </Button>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>{t("aiPlatform.priceSuggestions.title")}</DialogTitle>
            <DialogDescription>
              {t("aiPlatform.priceSuggestions.description")}
            </DialogDescription>
          </DialogHeader>
          {lookup.isPending && (
            <p
              aria-live="polite"
              className="flex items-center gap-2 text-muted-foreground text-sm"
            >
              <Loader2Icon className="size-4 animate-spin" />
              {t("aiPlatform.priceSuggestions.loading")}
            </p>
          )}
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {result && (
            <>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground text-xs">
                <a
                  className="underline"
                  href={result.sourceUrl}
                  rel="noreferrer"
                  target="_blank"
                >
                  {t("aiPlatform.priceSuggestions.source", {
                    name: result.sourceName,
                  })}
                </a>
                {result.providerPricingUrl !== result.sourceUrl && (
                  <a
                    className="underline"
                    href={result.providerPricingUrl}
                    rel="noreferrer"
                    target="_blank"
                  >
                    {t("aiPlatform.priceSuggestions.officialPricing")}
                  </a>
                )}
                <span>
                  {t("aiPlatform.priceSuggestions.fetchedAt", {
                    date: format.dateTime(new Date(result.fetchedAt), {
                      dateStyle: "medium",
                      timeStyle: "short",
                    }),
                  })}
                </span>
              </div>
              {previews.some(
                (preview) =>
                  preview.pricing?.type === "token" &&
                  preview.referenceRates?.some(
                    (rate) =>
                      rate.kind === "imageInput" || rate.kind === "audioInput",
                  ),
              ) && (
                <p className="text-muted-foreground text-xs">
                  {t("aiPlatform.priceSuggestions.sharedInputHint")}
                </p>
              )}
              <div className="min-h-0 overflow-auto rounded-md border">
                <Table>
                  <TableHeader className="sticky top-0 z-10 bg-background">
                    <TableRow>
                      <TableHead className="w-10">
                        <Checkbox
                          aria-label={t("actions.selectAll")}
                          checked={allSelected}
                          disabled={bulk.length === 0}
                          indeterminate={selectedCount > 0 && !allSelected}
                          onCheckedChange={(checked) =>
                            setSelected(
                              checked
                                ? new Set([
                                    ...selected,
                                    ...bulk.map((preview) => preview.model),
                                  ])
                                : new Set(),
                            )
                          }
                          title={t("actions.selectAll")}
                        />
                      </TableHead>
                      <TableHead>{t("aiPlatform.models.model")}</TableHead>
                      <TableHead>
                        {t("aiPlatform.priceSuggestions.currentPrice")}
                      </TableHead>
                      <TableHead>
                        {t("aiPlatform.priceSuggestions.suggestedPrice")}
                        <span className="block font-normal text-muted-foreground text-xs">
                          {t("aiPlatform.priceSuggestions.tokenOrder")}
                        </span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {previews.map((preview, index) => (
                      <TableRow key={preview.model}>
                        <TableCell>
                          <Checkbox
                            aria-label={t(
                              "aiPlatform.priceSuggestions.selectModel",
                              { model: rows[index].label },
                            )}
                            checked={selected.has(preview.model)}
                            disabled={
                              !preview.pricing || preview.status === "same"
                            }
                            onCheckedChange={(checked) =>
                              setSelected((current) => {
                                const next = new Set(current)
                                if (checked === true) {
                                  next.add(preview.model)
                                } else {
                                  next.delete(preview.model)
                                }
                                return next
                              })
                            }
                          />
                        </TableCell>
                        <TableCell
                          title={rows[index].providerModel ?? preview.model}
                        >
                          <span className="block font-medium">
                            {rows[index].label}
                          </span>
                        </TableCell>
                        <TableCell className="whitespace-nowrap tabular-nums">
                          {currentPrice(rows[index], preview.pricing)}
                        </TableCell>
                        <TableCell className="max-w-80 whitespace-normal">
                          <div className="flex items-start gap-2">
                            <div>
                              {suggestions
                                .get(preview.model)
                                ?.conditions?.map((condition) => (
                                  <p className="text-xs" key={condition}>
                                    {t(
                                      `aiPlatform.priceSuggestions.${condition}`,
                                    )}
                                  </p>
                                ))}
                              {preview.blockedReason && (
                                <p className="text-destructive">
                                  {t(
                                    `aiPlatform.priceSuggestions.${preview.blockedReason}`,
                                  )}
                                </p>
                              )}
                              {preview.pricing && newPrice(preview.pricing)}
                              {!preview.pricing &&
                              preview.referenceRates?.length ? (
                                <ReferenceRates
                                  rates={preview.referenceRates}
                                />
                              ) : null}
                              {!(
                                preview.blockedReason ||
                                preview.pricing ||
                                preview.referenceRates?.length
                              ) && t("aiPlatform.priceSuggestions.unavailable")}
                            </div>
                            {preview.tiered && (
                              <PriceHint
                                hint={t("aiPlatform.priceSuggestions.tiered")}
                              />
                            )}
                            {preview.status === "manual" && (
                              <PriceHint
                                hint={t(
                                  "aiPlatform.priceSuggestions.manualHint",
                                )}
                              />
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
          <DialogFooter>
            <Button
              onClick={() => setOpen(false)}
              type="button"
              variant="outline"
            >
              {t("actions.cancel")}
            </Button>
            {error && (
              <Button
                disabled={lookup.isPending}
                onClick={load}
                type="button"
                variant="outline"
              >
                {t("aiPlatform.priceSuggestions.trigger")}
              </Button>
            )}
            <Button
              disabled={!result || lookup.isPending || selected.size === 0}
              onClick={() => {
                onApply(previews, selected)
                setOpen(false)
              }}
              type="button"
            >
              {t("aiPlatform.priceSuggestions.apply", { count: selected.size })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
