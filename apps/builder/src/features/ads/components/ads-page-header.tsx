"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"

/** Header of every Ads page: the page title with the Beta tag, and its actions top-right. */
export function AdsPageHeader({
  actions,
  title,
}: {
  actions?: ReactNode
  title: string
}) {
  const t = useTranslations()
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-0 items-center gap-2">
        <h1 className="min-w-0 break-words font-semibold text-2xl leading-tight">
          {title}
        </h1>
        <Badge variant="secondary">{t("fields.beta")}</Badge>
      </div>
      {actions ? (
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      ) : null}
    </header>
  )
}
