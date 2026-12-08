"use client"

import type { ConversionEventImportReason } from "@chatbotx.io/database/partials"
import { useFormatter, useTranslations } from "next-intl"
import {
  importCountLines,
  importGroupLabelKey,
  importPreviewGroupLabelKey,
} from "../lib/import-count-lines"
import { type ImportErrorRow, importErrorText } from "../lib/import-error-text"

/**
 * How many rows ended in each way, every way on its own line with a plain name.
 * A preview (`dryRun`) words them as what would happen, since nothing was sent.
 */
export function ImportCounts({
  counts,
  errors,
  dryRun,
}: {
  counts: Partial<Record<ConversionEventImportReason, number>>
  errors: ImportErrorRow[]
  dryRun: boolean
}) {
  const t = useTranslations()
  const format = useFormatter()
  const labelKey = dryRun ? importPreviewGroupLabelKey : importGroupLabelKey
  return (
    <dl className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
      {importCountLines(counts, errors).map(({ group, count }) => (
        <div className="flex items-baseline justify-between gap-3" key={group}>
          <dt className="text-muted-foreground">{t(labelKey[group])}</dt>
          <dd className="font-medium tabular-nums">{format.number(count)}</dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * The rows that could not be used, with their row numbers and why. The server
 * keeps the first 50 as examples; `total` is how many failed, so the title says
 * "First 50 of 312" instead of pretending the list is complete.
 */
export function ImportErrorSample({
  errors,
  total,
}: {
  errors: ImportErrorRow[]
  total: number
}) {
  const t = useTranslations()
  if (errors.length === 0) {
    return null
  }
  return (
    <section className="flex flex-col gap-1.5">
      <h4 className="font-medium text-sm">
        {total > errors.length
          ? t("conversions.imports.errors.titlePartial", {
              shown: errors.length,
              total,
            })
          : t("conversions.imports.errors.title", { count: errors.length })}
      </h4>
      <ul className="flex flex-col gap-1 text-sm">
        {errors.map((error) => (
          <li
            className="flex gap-2 rounded-md border px-3 py-1.5"
            key={`${error.row ?? "file"}-${error.code ?? error.reason}`}
          >
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {error.row === undefined
                ? t("conversions.imports.errors.file")
                : t("conversions.imports.errors.row", { row: error.row })}
            </span>
            <span>{importErrorText(t, error)}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
