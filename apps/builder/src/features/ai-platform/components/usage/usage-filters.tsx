"use client"

import { aiProviderLabels } from "@chatbotx.io/ai/models"
import {
  platformAiChargeStatuses,
  platformAiProviders,
} from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@chatbotx.io/ui/components/ui/toggle-group"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import {
  type UsageRange,
  usageRanges,
  type useUsageFilters,
} from "../../hooks/use-usage-filters"
import { transactionStatusKeys } from "../../lib/transaction-format"
import { summarizeAiPlatformTransactionsSchema } from "../../schema/action"

const rangeKeys = {
  "1": "fields.today.label",
  "7": "aiPlatform.usage.range7",
  "30": "aiPlatform.usage.range30",
  "90": "aiPlatform.usage.range90",
  custom: "aiPlatform.usage.rangeCustom",
} as const satisfies Record<UsageRange, string>

const ALL_PROVIDERS = "all"

type Filters = ReturnType<typeof useUsageFilters>

/**
 * Two rows of filters: the day range (presets apply at once) and the
 * account / workspace / provider / model fields (applied with Apply). The
 * applied values live in the URL.
 */
export function UsageFilters({
  query,
  setQuery,
  input,
}: Pick<Filters, "query" | "setQuery" | "input">) {
  const t = useTranslations()
  const id = useId()
  const [draft, setDraft] = useState(() => ({
    from: input.from,
    to: input.to,
    email: query.email ?? "",
    workspace: query.workspace ?? "",
    provider: query.provider ?? ALL_PROVIDERS,
    model: query.model ?? "",
    feature: query.feature ?? "",
    status: query.status,
    free: query.free,
  }))
  const set =
    (key: "from" | "to" | "email" | "workspace" | "model" | "feature") =>
    (event: React.ChangeEvent<HTMLInputElement>) =>
      setDraft((current) => ({ ...current, [key]: event.target.value }))

  const parsedProvider = platformAiProviders.safeParse(draft.provider)
  const draftProvider = parsedProvider.success ? parsedProvider.data : undefined
  const draftValid = summarizeAiPlatformTransactionsSchema.safeParse({
    from: query.range === "custom" ? draft.from : input.from,
    to: query.range === "custom" ? draft.to : input.to,
    ownerEmail: draft.email.trim() || undefined,
    workspaceId: draft.workspace.trim() || undefined,
    provider: draftProvider,
    model: draft.model.trim() || undefined,
    feature: draft.feature.trim() || undefined,
  }).success

  const apply = () =>
    setQuery({
      ...(query.range === "custom" ? { from: draft.from, to: draft.to } : {}),
      email: draft.email.trim() || null,
      workspace: draft.workspace.trim() || null,
      provider: draftProvider ?? null,
      model: draft.model.trim() || null,
      feature: draft.feature.trim() || null,
      status: draft.status,
      free: draft.free,
    })

  const clear = () => {
    setDraft((current) => ({
      ...current,
      email: "",
      workspace: "",
      provider: ALL_PROVIDERS,
      model: "",
      feature: "",
      free: null,
      status: null,
    }))
    setQuery({
      email: null,
      workspace: null,
      provider: null,
      model: null,
      free: null,
      status: null,
      feature: null,
    })
  }

  const providerItems = [
    { value: ALL_PROVIDERS, label: t("aiPlatform.usage.allProviders") },
    ...platformAiProviders.options.map((provider) => ({
      value: provider,
      label: aiProviderLabels[provider],
    })),
  ]
  const statuses = [
    { value: "all", label: t("aiPlatform.models.filterAll") },
    ...platformAiChargeStatuses.options.map((status) => ({
      value: status,
      label: t(transactionStatusKeys[status]),
    })),
  ]
  const chargeType = draft.free ? "free" : "paid"
  const charges = [
    { value: "all", label: t("aiPlatform.models.filterAll") },
    { value: "paid", label: t("aiPlatform.transactions.paid") },
    { value: "free", label: t("billing.plan.free") },
  ]

  return (
    <Card className="py-4">
      <CardContent className="flex flex-col gap-4 px-4">
        <div className="flex flex-wrap items-end gap-3">
          <ToggleGroup
            aria-label={t("aiPlatform.usage.rangeLabel")}
            className="w-auto flex-wrap"
            onValueChange={(values) => {
              const next = usageRanges.find((range) => range === values[0])
              if (!next) {
                return
              }
              setQuery(
                next === "custom"
                  ? { range: next, from: draft.from, to: draft.to }
                  : { range: next, from: null, to: null },
              )
            }}
            value={[query.range]}
            variant="outline"
          >
            {usageRanges.map((range) => (
              <ToggleGroupItem
                className="w-auto flex-none whitespace-nowrap px-3"
                key={range}
                value={range}
              >
                {t(rangeKeys[range])}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {query.range === "custom" && (
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex flex-col gap-1.5">
                <Label className="text-xs" htmlFor={`${id}-from`}>
                  {t("aiPlatform.usage.from")}
                </Label>
                <Input
                  className="w-40"
                  id={`${id}-from`}
                  onChange={set("from")}
                  type="date"
                  value={draft.from}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label className="text-xs" htmlFor={`${id}-to`}>
                  {t("aiPlatform.usage.to")}
                </Label>
                <Input
                  className="w-40"
                  id={`${id}-to`}
                  onChange={set("to")}
                  type="date"
                  value={draft.to}
                />
              </div>
            </div>
          )}
          <span className="pb-2 text-muted-foreground text-xs">
            {t("aiPlatform.usage.utcNote", { from: input.from, to: input.to })}
          </span>
        </div>
        <form
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (draftValid) {
              apply()
            }
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label className="text-xs" htmlFor={`${id}-email`}>
              {t("aiPlatform.usage.account")}
            </Label>
            <Input
              id={`${id}-email`}
              onChange={set("email")}
              placeholder={t("fields.email.placeholder")}
              type="email"
              value={draft.email}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label className="text-xs" htmlFor={`${id}-workspace`}>
              {t("aiPlatform.usage.workspaceId")}
            </Label>
            <Input
              id={`${id}-workspace`}
              inputMode="numeric"
              onChange={set("workspace")}
              value={draft.workspace}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label className="text-xs">{t("aiPlatform.usage.provider")}</Label>
            <Select
              items={providerItems}
              onValueChange={(value) =>
                setDraft((current) => ({
                  ...current,
                  provider: String(value ?? ALL_PROVIDERS),
                }))
              }
              value={draft.provider}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {providerItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label className="text-xs" htmlFor={`${id}-model`}>
              {t("fields.model.label")}
            </Label>
            <Input
              id={`${id}-model`}
              onChange={set("model")}
              value={draft.model}
            />
          </div>
          {!query.history && (
            <>
              <div className="flex flex-col gap-1.5">
                <Label className="text-xs" htmlFor={`${id}-feature`}>
                  {t("aiPlatform.transactions.feature")}
                </Label>
                <Input
                  id={`${id}-feature`}
                  onChange={set("feature")}
                  value={draft.feature}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label className="text-xs" htmlFor={`${id}-status`}>
                  {t("fields.status.label")}
                </Label>
                <Select
                  items={statuses}
                  onValueChange={(value) =>
                    setDraft((current) => ({
                      ...current,
                      status:
                        platformAiChargeStatuses.safeParse(value).data ?? null,
                    }))
                  }
                  value={draft.status ?? "all"}
                >
                  <SelectTrigger className="w-full" id={`${id}-status`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {statuses.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label className="text-xs" htmlFor={`${id}-charge`}>
                  {t("actions.billing")}
                </Label>
                <Select
                  items={charges}
                  onValueChange={(value) =>
                    setDraft((current) => ({
                      ...current,
                      free: value === "all" ? null : value === "free",
                    }))
                  }
                  value={draft.free === null ? "all" : chargeType}
                >
                  <SelectTrigger className="w-full" id={`${id}-charge`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {charges.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </>
          )}
          <div className="flex items-end gap-2">
            <Button onClick={clear} type="button" variant="ghost">
              {t("aiPlatform.usage.clearFilters")}
            </Button>
            <Button disabled={!draftValid} type="submit">
              {t("aiPlatform.usage.apply")}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}
