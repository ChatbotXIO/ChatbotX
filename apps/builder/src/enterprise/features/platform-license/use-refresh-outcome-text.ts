"use client"

import { useTranslations } from "next-intl"
import { refreshOutcomeLabelKey } from "./license-view"

/** Turns a recorded refresh outcome into translated text (R3, R10). */
export function useRefreshOutcomeText() {
  const t = useTranslations("platformAdmin.license.refreshOutcomes")
  return (outcome: string): string => {
    const label = refreshOutcomeLabelKey(outcome)
    if (label.key === "refreshed" || label.key === "unchanged") {
      return t(label.key)
    }
    const reason = label.reason ?? "unknown"
    const reasonText =
      reason === "http"
        ? t("reasons.http", { status: label.httpStatus ?? 0 })
        : t(`reasons.${reason}`)
    return t(label.key, { reason: reasonText })
  }
}
