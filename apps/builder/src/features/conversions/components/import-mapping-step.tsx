"use client"

import type { ConversionEventImportColumnMap } from "@chatbotx.io/database/partials"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { useTranslations } from "next-intl"
import { CurrencySelect } from "@/features/meta-conversions/components/currency-select"
import {
  IMPORT_FIELDS,
  importFieldHintKey,
  importFieldLabelKey,
  type MappingIssue,
  withColumn,
} from "../lib/import-mapping"
import { eventLabelKey } from "../lib/labels"
import { REPORTABLE_EVENT_TYPES } from "../lib/rule-form"
import { CheckboxRow } from "./checkbox-row"

const NO_COLUMN = "__no-column__"
const NO_EVENT = "__no-event__"

const issueKey = {
  customer: "conversions.imports.map.issues.customer",
  time: "conversions.imports.map.issues.time",
  event: "conversions.imports.map.issues.event",
} as const satisfies Record<MappingIssue, string>

export type ImportSettings = {
  columnMap: ConversionEventImportColumnMap
  /** One event for every row of a file with no event column. */
  defaultEvent: string
  /** The currency of rows that have a value but no currency cell; empty uses the store's. */
  currency: string
  allowDuplicates: boolean
}

type ImportMappingStepProps = {
  headers: string[]
  settings: ImportSettings
  onChange: (settings: ImportSettings) => void
  issue: MappingIssue | null
  disabled: boolean
}

/** Step 2: which column of the file feeds which field of the event, starting from the ones recognised by name. */
export function ImportMappingStep({
  headers,
  settings,
  onChange,
  issue,
  disabled,
}: ImportMappingStepProps) {
  const t = useTranslations()
  const eventItems = [
    { value: NO_EVENT, label: t("conversions.imports.map.chooseEvent") },
    ...REPORTABLE_EVENT_TYPES.map((event) => ({
      value: event,
      label: t(eventLabelKey[event] ?? event),
    })),
  ]
  const columnItems = [
    { value: NO_COLUMN, label: t("conversions.imports.map.noColumn") },
    ...headers.map((header) => ({ value: header, label: header })),
  ]

  return (
    <div className="flex flex-col gap-5">
      <p className="text-muted-foreground text-sm">
        {t("conversions.imports.map.description")}
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        {IMPORT_FIELDS.map((field) => {
          const hintKey = importFieldHintKey[field]
          return (
            <div className="flex flex-col gap-1.5 text-sm" key={field}>
              <span className="font-medium">
                {t(importFieldLabelKey[field])}
              </span>
              <Select
                disabled={disabled}
                items={columnItems}
                onValueChange={(next) =>
                  onChange({
                    ...settings,
                    columnMap: withColumn(
                      settings.columnMap,
                      field,
                      typeof next === "string" && next !== NO_COLUMN
                        ? next
                        : null,
                    ),
                  })
                }
                value={settings.columnMap[field] ?? NO_COLUMN}
              >
                <SelectTrigger
                  aria-label={t(importFieldLabelKey[field])}
                  className="w-full"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {columnItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {hintKey ? (
                <span className="text-muted-foreground text-xs">
                  {t(hintKey)}
                </span>
              ) : null}
            </div>
          )
        })}
      </div>

      {settings.columnMap.eventName ? null : (
        <div className="flex flex-col gap-1.5 text-sm">
          <span className="font-medium">
            {t("conversions.imports.map.defaultEvent")}
          </span>
          <Select
            disabled={disabled}
            items={eventItems}
            onValueChange={(next) =>
              onChange({
                ...settings,
                defaultEvent:
                  typeof next === "string" && next !== NO_EVENT ? next : "",
              })
            }
            value={settings.defaultEvent || NO_EVENT}
          >
            <SelectTrigger
              aria-label={t("conversions.imports.map.defaultEvent")}
              className="w-full"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {eventItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {settings.columnMap.currency ? null : (
        <div className="flex flex-col gap-1.5 text-sm">
          <span className="font-medium">
            {t("conversions.imports.map.defaultCurrency")}
          </span>
          <CurrencySelect
            className="w-full"
            disabled={disabled}
            onValueChange={(currency) => onChange({ ...settings, currency })}
            placeholder={t("conversions.imports.map.storeCurrency")}
            value={settings.currency}
          />
        </div>
      )}

      <CheckboxRow
        checked={settings.allowDuplicates}
        disabled={disabled}
        hint={t("conversions.imports.map.allowDuplicatesHint")}
        onCheckedChange={(allowDuplicates) =>
          onChange({ ...settings, allowDuplicates })
        }
      >
        {t("conversions.imports.map.allowDuplicates")}
      </CheckboxRow>

      <p className="text-muted-foreground text-xs">
        {t("conversions.imports.map.timezone")}
      </p>
      {issue ? (
        <p className="text-destructive text-sm" role="alert">
          {t(issueKey[issue])}
        </p>
      ) : null}
    </div>
  )
}
