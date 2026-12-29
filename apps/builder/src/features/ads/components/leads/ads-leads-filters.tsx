"use client"

import { adsLeadStatuses } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { useTranslations } from "next-intl"
import { useId, useMemo } from "react"
import { FilterSelect } from "@/components/filter-select"
import type { useAdsLeadFilters } from "../../hooks/use-ads-lead-filters"
import { LEAD_STATUS_KEY } from "../../lib/lead-view"

const ANY = "any"

type Filters = ReturnType<typeof useAdsLeadFilters>

/** The filters of the leads list: network, status, lead form, and the day range the lead was submitted in. */
export function AdsLeadsFilters({ filters }: { filters: Filters }) {
  const t = useTranslations()
  const formId = useId()
  const fromId = useId()
  const toId = useId()
  const testId = useId()
  const { params, setParams, activeCount } = filters
  const networkOptions = useMemo(
    () => [
      { value: ANY, label: t("ads.leads.filters.anyNetwork") },
      { value: "meta", label: t("ads.leads.network.meta") },
      { value: "google", label: t("ads.leads.network.google") },
      { value: "none", label: t("ads.leads.network.none") },
    ],
    [t],
  )
  const statusOptions = useMemo(
    () => [
      { value: ANY, label: t("ads.leads.filters.anyStatus") },
      ...adsLeadStatuses.map((status) => ({
        value: status,
        label: t(LEAD_STATUS_KEY[status]),
      })),
    ],
    [t],
  )
  return (
    <search className="flex flex-wrap items-end gap-3">
      <FilterSelect
        label={t("ads.leads.filters.network")}
        onChange={(value) =>
          setParams({ network: value === ANY ? null : value })
        }
        options={networkOptions}
        value={params.network ?? ANY}
      />
      <FilterSelect
        label={t("ads.leads.filters.status")}
        onChange={(value) =>
          setParams({
            status: adsLeadStatuses.find((status) => status === value) ?? null,
          })
        }
        options={statusOptions}
        value={params.status ?? ANY}
      />
      <div className="flex flex-col gap-1">
        <label className="text-muted-foreground text-xs" htmlFor={formId}>
          {t("ads.leads.filters.form")}
        </label>
        <Input
          className="h-8 w-44"
          defaultValue={params.formId ?? ""}
          id={formId}
          inputMode="numeric"
          key={params.formId ?? ""}
          onBlur={(event) =>
            setParams({ formId: event.target.value.trim() || null })
          }
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              setParams({ formId: event.currentTarget.value.trim() || null })
            }
          }}
          placeholder={t("ads.leads.filters.formPlaceholder")}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label className="text-muted-foreground text-xs" htmlFor={fromId}>
          {t("ads.leads.filters.from")}
        </label>
        <Input
          className="h-8 w-40"
          id={fromId}
          onChange={(event) => setParams({ from: event.target.value || null })}
          type="date"
          value={params.from ?? ""}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label className="text-muted-foreground text-xs" htmlFor={toId}>
          {t("ads.leads.filters.to")}
        </label>
        <Input
          className="h-8 w-40"
          id={toId}
          onChange={(event) => setParams({ to: event.target.value || null })}
          type="date"
          value={params.to ?? ""}
        />
      </div>
      <div className="flex min-h-8 items-center gap-2">
        <Switch
          checked={params.test === true}
          id={testId}
          onCheckedChange={(checked) => setParams({ test: checked || null })}
        />
        <label className="text-sm" htmlFor={testId}>
          {t("ads.leads.filters.test")}
        </label>
      </div>
      {activeCount > 0 ? (
        <Button
          onClick={() =>
            setParams({
              network: null,
              status: null,
              formId: null,
              from: null,
              to: null,
              test: null,
            })
          }
          size="sm"
          type="button"
          variant="ghost"
        >
          {t("ads.leads.filters.clear")}
        </Button>
      ) : null}
    </search>
  )
}
