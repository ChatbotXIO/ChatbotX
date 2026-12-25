"use client"

import {
  type MultiSelectLabels,
  MultiSelectLabelsProvider,
} from "@chatbotx.io/ui/components/ui/sersavan/multi-select"
import { useTranslations } from "next-intl"
import { type ReactNode, useMemo } from "react"

/**
 * Feeds translated search, empty, clear and chip labels to every `MultiSelect`
 * of packages/ui, which has no i18n of its own and otherwise shows English.
 */
export function MultiSelectLabelsBridge({ children }: { children: ReactNode }) {
  const t = useTranslations()

  const labels = useMemo(
    (): MultiSelectLabels => ({
      searchPlaceholder: t("actions.search"),
      searchAriaLabel: t("actions.search"),
      empty: t("messages.noResults"),
      clear: t("actions.clear"),
      clearAllAriaLabel: () => t("actions.clear"),
      close: t("templateStore.close"),
      selectAll: () => t("actions.selectAll"),
      removeAriaLabel: (name) => t("templateStore.removeChip", { name }),
      moreSelected: (count) => t("templateStore.moreSelected", { count }),
    }),
    [t],
  )

  return (
    <MultiSelectLabelsProvider value={labels}>
      {children}
    </MultiSelectLabelsProvider>
  )
}
