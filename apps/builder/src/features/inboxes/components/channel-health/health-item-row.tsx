"use client"

import type {
  ChannelHealthItem,
  ChannelHealthStatus,
} from "@chatbotx.io/business"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  CircleHelpIcon,
  type LucideIcon,
  XCircleIcon,
} from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"

const STATUS_STYLES: Record<
  ChannelHealthStatus,
  { Icon: LucideIcon; tone: string; rail: string }
> = {
  ok: {
    Icon: CheckCircle2Icon,
    tone: "text-emerald-700 dark:text-emerald-400",
    rail: "border-l-emerald-500",
  },
  warning: {
    Icon: AlertTriangleIcon,
    tone: "text-amber-700 dark:text-amber-400",
    rail: "border-l-amber-500",
  },
  error: {
    Icon: XCircleIcon,
    tone: "text-rose-700 dark:text-rose-400",
    rail: "border-l-rose-500",
  },
  unknown: {
    Icon: CircleHelpIcon,
    tone: "text-muted-foreground",
    rail: "border-l-muted-foreground/40",
  },
}

type SentinelLabelKey =
  | "never"
  | "tokenValid"
  | "tokenInvalid"
  | "webhookUrlNotVerifiable"

/** Language-neutral values a row sends, per row, and the label each shows. */
const SENTINEL_LABEL_KEYS: Partial<
  Record<ChannelHealthItem["key"], Partial<Record<string, SentinelLabelKey>>>
> = {
  token: { valid: "tokenValid", invalid: "tokenInvalid" },
  tokenExpiresAt: { never: "never" },
  webhookUrl: { notVerifiable: "webhookUrlNotVerifiable" },
}

/** Rows that hold a count, shown with digit grouping (never a phone number). */
const COUNT_KEYS = new Set<ChannelHealthItem["key"]>([
  "totalContacts",
  "followers",
  "mediaCount",
  "pendingUpdates",
])

const DATE_KEY = /At$/
/** Shown for a field that needs the channel's API when that read failed. */
export const UNREAD_VALUE = "—"
/** A value this long (a webhook field or permission list) takes the whole row on a wide panel. */
const WIDE_VALUE_LENGTH = 80

/** A value as people read it: dates and counts localized, sentinels translated. */
export function useHealthValue() {
  const t = useTranslations("channelHealth")
  const format = useFormatter()
  return (entry: ChannelHealthItem): string | null => {
    if (entry.value === null) {
      return null
    }
    const sentinel = SENTINEL_LABEL_KEYS[entry.key]?.[entry.value]
    if (sentinel) {
      return t(sentinel)
    }
    if (DATE_KEY.test(entry.key) && !Number.isNaN(Date.parse(entry.value))) {
      return format.dateTime(new Date(entry.value), {
        dateStyle: "medium",
        timeStyle: "short",
      })
    }
    if (COUNT_KEYS.has(entry.key)) {
      return format.number(Number(entry.value))
    }
    if (entry.value === "true" || entry.value === "false") {
      return entry.value === "true" ? "✓" : "✕"
    }
    return entry.value
  }
}

/** One check: a card with a status-colored edge and icon, the value, then the detail. */
export function HealthCheckRow({ entry }: { entry: ChannelHealthItem }) {
  const t = useTranslations("channelHealth")
  const readValue = useHealthValue()
  const status = entry.status ?? "unknown"
  const { Icon, tone, rail } = STATUS_STYLES[status]
  const value = readValue(entry)

  return (
    <li
      className={cn(
        "flex gap-3 rounded-lg border border-l-2 bg-muted/30 px-3 py-2.5 transition-colors hover:bg-muted/60",
        (value?.length ?? 0) > WIDE_VALUE_LENGTH && "@3xl:col-span-2",
        rail,
      )}
    >
      <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", tone)} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <span className="font-medium text-sm">{t(`items.${entry.key}`)}</span>
          <span className={cn("text-xs", tone)}>{t(`status.${status}`)}</span>
        </div>
        {value || status === "unknown" ? (
          <p className="mt-0.5 break-words font-mono text-muted-foreground text-xs">
            {value ?? UNREAD_VALUE}
          </p>
        ) : null}
        {entry.detail ? (
          <p className="mt-1 break-words text-muted-foreground text-xs">
            {entry.detail}
          </p>
        ) : null}
      </div>
    </li>
  )
}

/** A plain fact (followers, category): label above a prominent value, shown in full. */
export function HealthFactTile({ entry }: { entry: ChannelHealthItem }) {
  const t = useTranslations("channelHealth")
  const readValue = useHealthValue()
  const value = readValue(entry)

  return (
    <div
      className={cn(
        "rounded-lg border bg-muted/30 px-3 py-2.5 transition-colors hover:bg-muted/60",
        (value?.length ?? 0) > WIDE_VALUE_LENGTH && "@3xl:col-span-2",
      )}
    >
      <dt className="text-muted-foreground text-xs">
        {t(`items.${entry.key}`)}
      </dt>
      <dd className="mt-1 break-words font-semibold text-sm tabular-nums">
        {value ?? UNREAD_VALUE}
      </dd>
      {entry.detail ? (
        <dd className="mt-0.5 break-words text-muted-foreground text-xs">
          {entry.detail}
        </dd>
      ) : null}
    </div>
  )
}
