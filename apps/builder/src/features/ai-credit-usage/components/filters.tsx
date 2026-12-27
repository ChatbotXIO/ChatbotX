"use client"

import type {
  AiCreditUsageOverview,
  AiCreditUsageQuery,
} from "@chatbotx.io/business/ai-platform/client"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@chatbotx.io/ui/components/ui/collapsible"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { SlidersHorizontalIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import {
  aiCreditFeatureOptions,
  useAiCreditFeatureLabel,
} from "../lib/features"
import { defaultAiCreditDates } from "../lib/format"
import { AiCreditWorkspaceFilter } from "./workspace-filter"

function FilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: { value: string; label: string }[]
  onChange: (value: string) => void
}) {
  const id = useId()
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select
        onValueChange={(value) => {
          if (typeof value === "string") {
            onChange(value)
          }
        }}
        value={value}
      >
        <SelectTrigger className="w-full" id={id}>
          <SelectValue>
            {options.find((option) => option.value === value)?.label ?? value}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

export function AiCreditFilters({
  query,
  overview,
  onApply,
}: {
  query: AiCreditUsageQuery
  overview?: AiCreditUsageOverview
  onApply: (query: AiCreditUsageQuery) => void
}) {
  const t = useTranslations("aiCreditUsage")
  const featureLabel = useAiCreditFeatureLabel()
  const [draft, setDraft] = useState(query)
  const fromId = useId()
  const toId = useId()
  const today = defaultAiCreditDates().to
  const earliest = defaultAiCreditDates(400).from
  const all = { value: "all", label: t("all") }
  const features = aiCreditFeatureOptions(
    overview?.features.map((row) => row.feature) ?? [],
    draft.feature,
  ).map((feature) => ({ value: feature, label: featureLabel(feature) }))
  return (
    <form
      className="space-y-3 rounded-lg border p-4"
      onSubmit={(event) => {
        event.preventDefault()
        onApply(draft)
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="grid gap-1.5">
          <Label htmlFor={fromId}>{t("from")}</Label>
          <Input
            id={fromId}
            max={draft.to || today}
            min={earliest}
            onChange={(event) =>
              setDraft({ ...draft, from: event.target.value })
            }
            required
            type="date"
            value={draft.from}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={toId}>{t("to")}</Label>
          <Input
            id={toId}
            max={today}
            min={draft.from || earliest}
            onChange={(event) => setDraft({ ...draft, to: event.target.value })}
            required
            type="date"
            value={draft.to}
          />
        </div>
        <AiCreditWorkspaceFilter
          onChange={(filterWorkspaceId) =>
            setDraft({ ...draft, filterWorkspaceId })
          }
          value={draft.filterWorkspaceId}
        />
        <FilterSelect
          label={t("feature")}
          onChange={(value) =>
            setDraft({ ...draft, feature: value === "all" ? undefined : value })
          }
          options={[all, ...features]}
          value={draft.feature ?? "all"}
        />
      </div>
      <Collapsible
        className="space-y-3"
        defaultOpen={query.status !== undefined}
      >
        <div className="flex flex-wrap items-center gap-2">
          {[7, 30, 90].map((days) => (
            <Button
              aria-pressed={
                draft.from === defaultAiCreditDates(days).from &&
                draft.to === today
              }
              key={days}
              onClick={() => {
                const next = { ...draft, ...defaultAiCreditDates(days) }
                setDraft(next)
                onApply(next)
              }}
              size="sm"
              type="button"
              variant={
                draft.from === defaultAiCreditDates(days).from &&
                draft.to === today
                  ? "secondary"
                  : "outline"
              }
            >
              {t("lastDays", { days })}
            </Button>
          ))}
          <Button size="sm" type="submit">
            {t("apply")}
          </Button>
          <Button
            onClick={() => {
              const next = defaultAiCreditDates()
              setDraft(next)
              onApply(next)
            }}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("reset")}
          </Button>
          <CollapsibleTrigger
            className="ms-auto"
            render={<Button size="sm" type="button" variant="ghost" />}
          >
            <SlidersHorizontalIcon className="size-4" />
            {t("advancedFilters")}
            {draft.status && (
              <span className="rounded bg-muted px-1.5 text-xs">
                {t(draft.status)}
              </span>
            )}
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent className="space-y-2 pt-2">
          <div className="max-w-sm">
            <FilterSelect
              label={t("status")}
              onChange={(value) =>
                setDraft({
                  ...draft,
                  status:
                    value === "all"
                      ? undefined
                      : (value as AiCreditUsageQuery["status"]),
                })
              }
              options={[
                all,
                { value: "pending", label: t("pending") },
                { value: "settled", label: t("settled") },
                { value: "failed", label: t("failed") },
              ]}
              value={draft.status ?? "all"}
            />
          </div>
          <p className="text-muted-foreground text-xs">{t("statusHint")}</p>
        </CollapsibleContent>
      </Collapsible>
    </form>
  )
}
