"use client"

import type { EntityChangeResult } from "@chatbotx.io/business/ads-entity-management/entity-change-schema"
import { useLocale, useTranslations } from "next-intl"
import { ENTITY_CHANGE_CODE_KEYS } from "../lib/ads-entity-change"
import { formatMoney } from "../lib/format-ads-metric"

/** Extra numbers a refusal's words may carry. */
export type EntityCodeDetails = {
  currency: string | null
  decimals: number
  minimumBudget: string | null
  seconds: number | null
}

/** The refusal `code` in words, with the numbers that explain it. */
export function useEntityCodeText() {
  const t = useTranslations()
  const locale = useLocale()
  return (
    code: keyof typeof ENTITY_CHANGE_CODE_KEYS,
    details: EntityCodeDetails,
  ): string =>
    t(ENTITY_CHANGE_CODE_KEYS[code], {
      decimals: details.decimals,
      minimum:
        details.minimumBudget === null
          ? ""
          : formatMoney(
              locale,
              Number(details.minimumBudget),
              details.currency,
            ),
      seconds: details.seconds ?? 30,
    })
}

/** What an answer of `ads.updateEntity` says to the person. */
export function useEntityResultText() {
  const t = useTranslations()
  const codeText = useEntityCodeText()
  return (
    result: Pick<EntityChangeResult, "outcome" | "code" | "retryAfterSeconds">,
    details: Omit<EntityCodeDetails, "seconds">,
  ): string => {
    switch (result.outcome) {
      case "updated":
        return t("ads.entityChange.result.updated")
      case "unchanged":
        return t("ads.entityChange.result.unchanged")
      case "unverified":
        return t("ads.entityChange.result.unverified")
      case "rejected":
        return result.code
          ? codeText(result.code, {
              ...details,
              seconds: result.retryAfterSeconds ?? null,
            })
          : t("ads.entityChange.code.providerRejected")
      default:
        return result.outcome satisfies never
    }
  }
}
