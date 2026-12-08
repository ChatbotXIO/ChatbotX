"use client"

import type { ImportStatus } from "@chatbotx.io/database/partials"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { useTranslations } from "next-intl"

const statusLabelKey = {
  pending: "conversions.imports.status.pending",
  processing: "conversions.imports.status.processing",
  completed: "conversions.imports.status.completed",
  failed: "conversions.imports.status.failed",
  cancelled: "conversions.imports.status.cancelled",
} as const satisfies Record<ImportStatus, string>

const statusVariant = {
  pending: "outline",
  processing: "secondary",
  completed: "secondary",
  failed: "destructive",
  cancelled: "outline",
} as const satisfies Record<
  ImportStatus,
  "outline" | "secondary" | "destructive"
>

/** The status of an import in a plain word; a preview says so, since it sends nothing. */
export function ImportStatusBadge({
  status,
  dryRun,
}: {
  status: ImportStatus
  dryRun: boolean
}) {
  const t = useTranslations()
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Badge variant={statusVariant[status]}>{t(statusLabelKey[status])}</Badge>
      {dryRun ? (
        <Badge variant="outline">
          {t("conversions.imports.preview.badge")}
        </Badge>
      ) : null}
    </span>
  )
}
