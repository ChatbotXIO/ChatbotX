"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { LockIcon, XIcon } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { useWorkspaceTimezone } from "@/features/workspaces/provider/workspace-display-settings-provider"
import type { ContactFilterCondition } from "../schema"
import {
  type FieldConfig,
  formatClickedAdSelectorLabel,
  formatCtwaRetargetChipLabel,
  formatFilterConditionValue,
} from "./contact-filter-config"
import { pipelineItemConfigName } from "./pipeline-item-filter-config"

type ContactFilterConditionRowProps = {
  row: ContactFilterCondition
  configs: FieldConfig[]
  operatorLabelByValue: Map<string, string>
  onEdit: () => void
  onRemove: () => void
  /**
   * The viewer may not see or change this condition (email, phone, ...): it is
   * kept in the filter and shown with a masked value, never edited or dropped.
   */
  locked?: boolean
}

/** A machine-generated condition: removable, never edited by hand. */
export const ReadOnlyConditionRow = ({
  label,
  onRemove,
}: {
  label: string
  onRemove: () => void
}) => {
  const t = useTranslations()
  return (
    <div className="flex min-h-11 items-center gap-2 rounded-md border bg-muted/40 px-3">
      <span className="flex-1 text-sm">{label}</span>
      <Button
        aria-label={t("actions.remove")}
        className="size-8 shrink-0 text-muted-foreground hover:text-destructive"
        onClick={onRemove}
        size="icon"
        type="button"
        variant="ghost"
      >
        <XIcon size={16} />
      </Button>
    </div>
  )
}

export const ContactFilterConditionRow = ({
  row,
  configs,
  operatorLabelByValue,
  onEdit,
  onRemove,
  locked = false,
}: ContactFilterConditionRowProps) => {
  const t = useTranslations()
  const locale = useLocale()
  const timeZone = useWorkspaceTimezone()

  // Machine-generated, no-operator condition (deep-linked from Ads Analytics'
  // Retarget menu) — render before any `row.operator` access, which this
  // branch of the union doesn't have. Removable but not hand-editable.
  // `"segment" in row` (not `row.field === "ctwaRetarget"`) narrows cleanly:
  // `ContactFilterField`'s backend enum includes "ctwaRetarget" too, which
  // leaks into the generic static-field schema's `field` literal (a
  // pre-existing looseness — see the `@ts-expect-error` in `schemas/index.ts`)
  // — `field ===` alone wouldn't exclude that leaked, operator-bearing member.
  if ("segment" in row) {
    return (
      <ReadOnlyConditionRow
        label={formatCtwaRetargetChipLabel(row, t)}
        onRemove={onRemove}
      />
    )
  }

  // An exact clicked-ad condition (`adClick`, from the Ads page link): its
  // selector has no operator/value to edit, so it is shown read-only.
  if ("adClick" in row && row.adClick) {
    return (
      <ReadOnlyConditionRow
        label={formatClickedAdSelectorLabel(row.adClick, t, locale, timeZone)}
        onRemove={onRemove}
      />
    )
  }

  const isCustomField = row.field === "customField"
  const isBotField = row.field === "botField"
  const isCouponTopic = row.field === "couponTopic"
  const isLeaderboardScore = row.field === "leaderboardScore"
  const isPipelineItem = row.field === "pipelineItem"
  const fieldConfig = configs.find((c) => {
    if (isCustomField && "customFieldId" in row) {
      return String(c.customFieldId) === String(row.customFieldId)
    }
    if (isBotField && "botFieldId" in row) {
      return String(c.botFieldId) === String(row.botFieldId)
    }
    if (isCouponTopic && "topicId" in row) {
      return String(c.topicId) === String(row.topicId)
    }
    if (isLeaderboardScore && "leaderboardId" in row) {
      return String(c.leaderboardId) === String(row.leaderboardId)
    }
    if (isPipelineItem && "attribute" in row) {
      return c.name === pipelineItemConfigName(row)
    }
    return c.name === row.field
  })
  const fieldLabel =
    fieldConfig?.label ??
    (() => {
      if (isCustomField) {
        return t("fields.customField.label")
      }
      if (isBotField) {
        return t("fields.botField.label")
      }
      if (isCouponTopic) {
        return t("condition.fields.couponTopic")
      }
      if (isLeaderboardScore) {
        return t("condition.fields.leaderboardScore")
      }
      if (isPipelineItem) {
        return t("condition.fields.pipelineItem")
      }
      return t(`condition.fields.${row.field}`)
    })()
  const valueDisplay = formatFilterConditionValue(
    "value" in row ? row.value : undefined,
    fieldConfig,
    t,
  )
  const operatorLabel =
    fieldConfig?.operatorLabels?.[row.operator] ??
    operatorLabelByValue.get(row.operator) ??
    row.operator
  const editLabel = [fieldLabel, operatorLabel, valueDisplay]
    .filter(Boolean)
    .join(" ")

  if (locked) {
    return (
      <div
        className="flex min-h-11 items-center gap-2 rounded-md border bg-muted/40 px-3"
        title={t("condition.restricted.label")}
      >
        <LockIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="sr-only">{t("condition.restricted.label")}</span>
        <span className="flex flex-1 flex-wrap items-center gap-2">
          <span className="font-medium text-sm">{fieldLabel}</span>
          <span className="font-medium text-sm italic">{operatorLabel}</span>
          <span className="text-muted-foreground text-sm">
            {t("condition.restricted.value")}
          </span>
        </span>
      </div>
    )
  }

  return (
    <div className="flex min-h-11 items-center gap-2 rounded-md border bg-background px-3 transition-colors hover:bg-muted/50">
      <button
        aria-label={`${t("actions.edit")}: ${editLabel}`}
        className="flex flex-1 cursor-pointer flex-wrap items-center gap-2 text-start"
        onClick={onEdit}
        type="button"
      >
        <span className="font-medium text-sm">{fieldLabel}</span>
        <span className="font-medium text-sm italic">{operatorLabel}</span>
        <span className="text-sm">{valueDisplay}</span>
      </button>
      <Button
        aria-label={t("actions.remove")}
        className="size-8 shrink-0 text-muted-foreground hover:text-destructive"
        onClick={onRemove}
        size="icon"
        type="button"
        variant="ghost"
      >
        <XIcon size={16} />
      </Button>
    </div>
  )
}
