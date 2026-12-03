"use client"

import {
  BUDGET_WINDOW_DAYS,
  BUDGET_WINDOWS,
} from "@chatbotx.io/business/meta-business-agent/constants"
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
import { Trash2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import {
  type BudgetUnit,
  isBudgetUnit,
  isBudgetWindow,
  type LimitRow,
  type LimitRowIssue,
  parseLimit,
} from "../lib/usage-limit-rows"

export const UNIT_LABEL_KEYS = {
  aiReplies: "metaBusinessAgent.usageLimits.units.aiReplies",
  tokens: "metaBusinessAgent.usageLimits.units.tokens",
} as const satisfies Record<BudgetUnit, string>

const UNIT_HINT_KEYS = {
  aiReplies: "metaBusinessAgent.usageLimits.hints.aiReplies",
  tokens: "metaBusinessAgent.usageLimits.hints.tokens",
} as const satisfies Record<BudgetUnit, string>

const ISSUE_KEYS = {
  limitInvalid: "metaBusinessAgent.usageLimits.issues.limitInvalid",
  periodIncomplete: "metaBusinessAgent.usageLimits.issues.periodIncomplete",
  periodOrder: "metaBusinessAgent.usageLimits.issues.periodOrder",
  periodTooLong: "metaBusinessAgent.usageLimits.issues.periodTooLong",
  duplicate: "metaBusinessAgent.usageLimits.issues.duplicate",
} as const satisfies Record<LimitRowIssue, string>

const UNITS = ["aiReplies", "tokens"] as const satisfies readonly BudgetUnit[]

/** The messages of an empty limit are not shown until the admin typed something. */
const shownIssue = (row: LimitRow, issue: LimitRowIssue | null) =>
  issue === "limitInvalid" && row.limit.trim() === "" ? null : issue

type UsageLimitRowProps = {
  row: LimitRow
  index: number
  issue: LimitRowIssue | null
  disabled: boolean
  onChange: (patch: Partial<LimitRow>) => void
  onRemove: () => void
}

/** One limit: what it counts, how much, over which rolling window, and an optional campaign period. */
export function UsageLimitRow({
  row,
  index,
  issue,
  disabled,
  onChange,
  onRemove,
}: UsageLimitRowProps) {
  const t = useTranslations()
  const id = `mba-limit-${row.key}`
  const unitItems = UNITS.map((unit) => ({
    value: unit,
    label: t(UNIT_LABEL_KEYS[unit]),
  }))
  const windowItems = BUDGET_WINDOWS.map((window) => ({
    value: window,
    label: t("metaBusinessAgent.usageLimits.window", {
      days: BUDGET_WINDOW_DAYS[window],
    }),
  }))
  const limit = parseLimit(row.limit)
  const message = shownIssue(row, issue)

  return (
    <li className="space-y-2 rounded-md border p-2">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <Label htmlFor={`${id}-unit`}>
            {t("metaBusinessAgent.usageLimits.count")}
          </Label>
          <Select
            disabled={disabled}
            items={unitItems}
            onValueChange={(value) => {
              if (isBudgetUnit(value)) {
                onChange({ unit: value })
              }
            }}
            value={row.unit}
          >
            <SelectTrigger className="w-full" id={`${id}-unit`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {unitItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="w-24 space-y-1">
          <Label htmlFor={`${id}-limit`}>
            {t("metaBusinessAgent.usageLimits.limit")}
          </Label>
          <Input
            aria-invalid={message === "limitInvalid"}
            disabled={disabled}
            id={`${id}-limit`}
            inputMode="numeric"
            min={1}
            onChange={(event) => onChange({ limit: event.target.value })}
            type="number"
            value={row.limit}
          />
        </div>
        <div className="w-32 space-y-1">
          <Label htmlFor={`${id}-window`}>
            {t("metaBusinessAgent.usageLimits.every")}
          </Label>
          <Select
            disabled={disabled}
            items={windowItems}
            onValueChange={(value) => {
              if (isBudgetWindow(value)) {
                onChange({ window: value })
              }
            }}
            value={row.window}
          >
            <SelectTrigger className="w-full" id={`${id}-window`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {windowItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button
          aria-label={t("metaBusinessAgent.usageLimits.remove", {
            number: index + 1,
          })}
          disabled={disabled}
          onClick={onRemove}
          size="icon"
          type="button"
          variant="ghost"
        >
          <Trash2Icon />
        </Button>
      </div>
      {limit === null ? null : (
        <p className="text-muted-foreground text-xs">
          {t(UNIT_HINT_KEYS[row.unit], {
            limit,
            days: BUDGET_WINDOW_DAYS[row.window],
          })}
        </p>
      )}
      <Collapsible defaultOpen={Boolean(row.startDate || row.endDate)}>
        <CollapsibleTrigger className="text-muted-foreground text-xs underline-offset-2 hover:underline">
          {t("metaBusinessAgent.usageLimits.period")}
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-2 pt-2">
          <p className="text-muted-foreground text-xs">
            {t("metaBusinessAgent.usageLimits.periodHint")}
          </p>
          <div className="flex flex-wrap gap-2">
            <div className="space-y-1">
              <Label htmlFor={`${id}-start`}>
                {t("metaBusinessAgent.usageLimits.startDate")}
              </Label>
              <Input
                disabled={disabled}
                id={`${id}-start`}
                onChange={(event) =>
                  onChange({ startDate: event.target.value })
                }
                type="date"
                value={row.startDate}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${id}-end`}>
                {t("metaBusinessAgent.usageLimits.endDate")}
              </Label>
              <Input
                disabled={disabled}
                id={`${id}-end`}
                onChange={(event) => onChange({ endDate: event.target.value })}
                type="date"
                value={row.endDate}
              />
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
      {message ? (
        <p className="text-destructive text-xs" role="alert">
          {t(ISSUE_KEYS[message])}
        </p>
      ) : null}
    </li>
  )
}
