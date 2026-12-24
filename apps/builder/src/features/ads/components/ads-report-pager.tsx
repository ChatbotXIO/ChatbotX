"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useTranslations } from "next-intl"
import { FilterSelect } from "@/components/filter-select"
import type { levelNounKey } from "../lib/ads-level-noun"
import { PER_PAGE_OPTIONS } from "../schema/ads-overview-search-params"

type PerPage = (typeof PER_PAGE_OPTIONS)[number]

interface AdsReportPagerProps {
  /** The level's word, plural by the total: "ads", "ad sets", "campaigns"... */
  nounKey: ReturnType<typeof levelNounKey>
  onChange: (patch: { page: number } | { perPage: PerPage }) => void
  perPage: number
  report: {
    page: number
    perPage: number
    totalCount: number
    pageCount: number
  }
}

/** The range label, page-size select and previous / next buttons under an ads report table. */
export function AdsReportPager({
  report,
  perPage,
  nounKey,
  onChange,
}: AdsReportPagerProps) {
  const t = useTranslations()
  const pageCount = Math.max(1, report.pageCount)
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-4 text-sm">
      <span className="text-muted-foreground">
        {t("ads.performance.pager.range", {
          from: (report.page - 1) * report.perPage + 1,
          to: Math.min(report.page * report.perPage, report.totalCount),
          total: report.totalCount,
          noun: t(nounKey, { count: report.totalCount }),
        })}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <FilterSelect
          className="w-40"
          label={t("ads.performance.pager.perPageAria")}
          onChange={(value) => onChange({ perPage: Number(value) as PerPage })}
          options={PER_PAGE_OPTIONS.map((size) => ({
            value: String(size),
            label: t("ads.performance.pager.perPage", { count: size }),
          }))}
          size="default"
          value={String(perPage)}
        />
        <Button
          disabled={report.page <= 1}
          onClick={() => onChange({ page: report.page - 1 })}
          type="button"
          variant="outline"
        >
          {t("ads.performance.pager.previous")}
        </Button>
        <span aria-live="polite">
          {t("ads.performance.pager.page", {
            page: report.page,
            pages: pageCount,
          })}
        </span>
        <Button
          disabled={report.page >= pageCount}
          onClick={() => onChange({ page: report.page + 1 })}
          type="button"
          variant="outline"
        >
          {t("ads.performance.pager.next")}
        </Button>
      </div>
    </div>
  )
}
