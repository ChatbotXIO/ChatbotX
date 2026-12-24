"use client"

import {
  platformAiChargeStatuses,
  platformAiProviders,
} from "@chatbotx.io/database/partials"
import {
  parseAsBoolean,
  parseAsString,
  parseAsStringLiteral,
  useQueryStates,
} from "nuqs"
import { useMemo } from "react"
import {
  type SummarizeAiPlatformTransactionsInput,
  summarizeAiPlatformTransactionsSchema,
} from "../schema/action"

/** Day range presets of the Usage page; `custom` reads `from` / `to`. */
export const usageRanges = ["1", "7", "30", "90", "custom"] as const
export type UsageRange = (typeof usageRanges)[number]

const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_RANGE_DAYS = 1

/** `YYYY-MM-DD` in UTC: usage days are UTC. */
export const utcDay = (date: Date): string => date.toISOString().slice(0, 10)

const lastDays = (days: number) => {
  const now = Date.now()
  return {
    from: utcDay(new Date(now - (days - 1) * DAY_MS)),
    to: utcDay(new Date(now)),
  }
}

const usageFilterParsers = {
  range: parseAsStringLiteral(usageRanges).withDefault("1"),
  history: parseAsBoolean.withDefault(false),
  status: parseAsStringLiteral(platformAiChargeStatuses.options),
  feature: parseAsString,
  free: parseAsBoolean,
  from: parseAsString,
  to: parseAsString,
  email: parseAsString,
  workspace: parseAsString,
  provider: parseAsStringLiteral(platformAiProviders.options),
  model: parseAsString,
}

const optional = (value: string | null) => value?.trim() || undefined

/**
 * The Usage page's filters, kept in the URL (reload and shared links keep
 * them), and the action input they stand for.
 */
export function useUsageFilters() {
  const [query, setQuery] = useQueryStates(usageFilterParsers)

  const input = useMemo<SummarizeAiPlatformTransactionsInput>(() => {
    const range =
      query.range === "custom" && query.from && query.to
        ? { from: query.from, to: query.to }
        : lastDays(
            query.range === "custom" ? DEFAULT_RANGE_DAYS : Number(query.range),
          )
    return {
      ...range,
      ownerEmail: optional(query.email),
      workspaceId: optional(query.workspace),
      provider: query.provider ?? undefined,
      model: optional(query.model),
      ...(!query.history && {
        status: query.status ?? undefined,
        feature: optional(query.feature),
        free: query.free ?? undefined,
      }),
    }
  }, [query])

  const valid = summarizeAiPlatformTransactionsSchema.safeParse(input).success

  return { query, setQuery, input, valid }
}
