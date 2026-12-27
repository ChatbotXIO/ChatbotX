"use client"

import type { AdsChangeItem } from "@chatbotx.io/business/ads-entity-management/schema"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { useLocale, useTranslations } from "next-intl"
import {
  type HistoryOutcome,
  historyFieldKeyOf,
  historyNoteKeyOf,
  historyOutcomeOf,
  historyValueKindOf,
  isValuelessField,
  statusWordOf,
} from "../lib/ads-change-history"
import { formatMoney } from "../lib/format-ads-metric"

/** A stored value as the person reads it: money in the account's currency, a time in their own zone, a status word, `None` for no cap or no end. */
function useHistoryValue() {
  const t = useTranslations()
  const locale = useLocale()
  return (
    change: Pick<AdsChangeItem, "field" | "currency">,
    value: string | null,
  ): string => {
    switch (historyValueKindOf(change.field, value)) {
      case "none":
        return t("ads.history.none")
      case "time":
        return new Intl.DateTimeFormat(locale, {
          dateStyle: "medium",
          timeStyle: "short",
        }).format(new Date(value ?? ""))
      case "money":
        return formatMoney(locale, Number(value), change.currency)
      case "status": {
        const word = statusWordOf(value ?? "")
        if (word === "active") {
          return t("ads.performance.status.active")
        }
        return word === "paused"
          ? t("ads.performance.status.paused")
          : t("ads.history.valueUnknown")
      }
      default:
        return value ?? t("ads.history.none")
    }
  }
}

const OUTCOME_CLASS = {
  applied: "text-foreground",
  accepted: "text-foreground",
  checking: "text-amber-700 dark:text-amber-400",
  unconfirmed: "text-amber-700 dark:text-amber-400",
  rejected: "text-destructive",
} as const satisfies Record<HistoryOutcome["kind"], string>

/** One change: what changed on which object, from what to what, who, when and how it ended. */
export function AdsChangeHistoryItem({
  change,
  isObjectShown,
  isSourceShown = false,
  me,
}: {
  change: AdsChangeItem
  /** False when the whole list is one object's: its name would repeat on every row. */
  isObjectShown: boolean
  /** True when the list also holds what the network reports: ours then says where it was made. */
  isSourceShown?: boolean
  me: string
}) {
  const t = useTranslations()
  const locale = useLocale()
  const valueText = useHistoryValue()
  const outcome = historyOutcomeOf(change)
  const note = historyNoteKeyOf(change.code)
  const when = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(change.createdAt))
  const who = (() => {
    if (change.actor.kind === "token") {
      return t("ads.history.actor.token")
    }
    if (change.actor.id === me) {
      return t("ads.history.actor.you")
    }
    return change.actor.name ?? t("ads.history.actor.member")
  })()
  const outcomeText = (() => {
    switch (outcome.kind) {
      case "applied":
        return t("ads.history.state.applied")
      case "accepted":
        return outcome.effectiveAt
          ? t("ads.history.state.acceptedAt", {
              when: new Intl.DateTimeFormat(locale, {
                dateStyle: "medium",
                timeStyle: "short",
              }).format(new Date(outcome.effectiveAt)),
            })
          : t("ads.history.state.accepted")
      case "checking":
        return t("ads.history.state.checking")
      case "unconfirmed":
        return t("ads.history.state.unconfirmed")
      case "rejected":
        return t("ads.history.state.rejected", {
          reason: t(outcome.reasonKey),
        })
      default:
        return outcome satisfies never
    }
  })()
  const valueLine = () => {
    if (change.state === "rejected" || isValuelessField(change.field)) {
      return null
    }
    // Nothing was sent when the object already held the value: show that value, not an arrow to nothing.
    if (change.code === "alreadyAtTarget") {
      return (
        <span>{valueText(change, change.observed ?? change.expected)}</span>
      )
    }
    return (
      <span>
        {valueText(change, change.expected)}
        {" → "}
        {valueText(change, change.target)}
      </span>
    )
  }
  return (
    <li
      className="flex flex-col gap-1 border-b py-3 text-sm last:border-b-0"
      data-outcome={outcome.kind}
      data-testid="history-item"
    >
      <span className="flex flex-wrap items-center gap-2 font-medium">
        {t(historyFieldKeyOf(change.field))}
        {isSourceShown ? (
          <Badge variant="outline">
            {t("ads.networkHistory.fromChatbotX")}
          </Badge>
        ) : null}
        {isObjectShown ? (
          <span className="font-normal text-muted-foreground">
            {" · "}
            {change.objectName ?? change.objectId}
          </span>
        ) : null}
      </span>
      {valueLine()}
      <span className={OUTCOME_CLASS[outcome.kind]}>{outcomeText}</span>
      {outcome.kind === "applied" && note ? (
        <span className="text-muted-foreground text-xs">{t(note)}</span>
      ) : null}
      <span className="text-muted-foreground text-xs">
        {when} · {who}
      </span>
    </li>
  )
}
