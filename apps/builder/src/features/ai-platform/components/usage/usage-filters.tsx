"use client"

import { aiProviderLabels } from "@chatbotx.io/ai/models"
import { platformAiProviders } from "@chatbotx.io/database/partials"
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
import { summarizeAiPlatformUsageSchema } from "../../schema/action"

const rangeKeys = {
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
  }))
  const set =
    (key: "from" | "to" | "email" | "workspace" | "model") =>
    (event: React.ChangeEvent<HTMLInputElement>) =>
      setDraft((current) => ({ ...current, [key]: event.target.value }))

  const parsedProvider = platformAiProviders.safeParse(draft.provider)
  const draftProvider = parsedProvider.success ? parsedProvider.data : undefined
  const draftValid = summarizeAiPlatformUsageSchema.safeParse({
    from: query.range === "custom" ? draft.from : input.from,
    to: query.range === "custom" ? draft.to : input.to,
    ownerEmail: draft.email.trim() || undefined,
    workspaceId: draft.workspace.trim() || undefined,
    provider: draftProvider,
    model: draft.model.trim() || undefined,
  }).success

  const apply = () =>
    setQuery({
      ...(query.range === "custom" ? { from: draft.from, to: draft.to } : {}),
      email: draft.email.trim() || null,
      workspace: draft.workspace.trim() || null,
      provider: draftProvider ?? null,
      model: draft.model.trim() || null,
    })

  const clear = () => {
    setDraft((current) => ({
      ...current,
      email: "",
      workspace: "",
      provider: ALL_PROVIDERS,
      model: "",
    }))
    setQuery({ email: null, workspace: null, provider: null, model: null })
  }

  const providerItems = [
    { value: ALL_PROVIDERS, label: t("aiPlatform.usage.allProviders") },
    ...platformAiProviders.options.map((provider) => ({
      value: provider,
      label: aiProviderLabels[provider],
    })),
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
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[repeat(4,minmax(0,1fr))_auto]"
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
