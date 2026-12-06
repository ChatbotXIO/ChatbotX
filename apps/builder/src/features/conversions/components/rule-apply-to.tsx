"use client"

import { MAX_BATCH_RULE_DESTINATIONS } from "@chatbotx.io/business/ads-conversion/schema"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { useTranslations } from "next-intl"
import type { ApplyMode } from "../lib/rule-apply"
import { ChoiceChips } from "./choice-chips"
import { DestinationMultiSelect } from "./destination-multi-select"
import type { DestinationPick } from "./destination-search-list"
import { DestinationSelect } from "./destination-select"

type RuleApplyToProps = {
  mode: ApplyMode
  onModeChange: (mode: ApplyMode) => void
  /** The one destination of "This destination". */
  singleKey: string | null
  onSingleChange: (destinationKey: string) => void
  /** The destinations of "Choose destinations", with the names they were picked by. */
  chosen: DestinationPick[]
  onChosenChange: (chosen: DestinationPick[]) => void
  /** The page is already narrowed to one destination: it is not asked for again. */
  lockedKey: string | null
  disabled?: boolean
}

const LABEL_ID = "conversions-rule-apply-to"
const SINGLE_LABEL_ID = "conversions-rule-apply-single"

/**
 * Where a new rule goes: one destination, or the named destinations the seller
 * picks. Both pickers search the connected destinations on the server, so a
 * workspace with hundreds of Pages is never loaded whole. There is deliberately
 * no "all destinations": it would read as "and every one I connect later", which
 * a rule cannot do.
 */
export function RuleApplyTo({
  mode,
  onModeChange,
  singleKey,
  onSingleChange,
  chosen,
  onChosenChange,
  lockedKey,
  disabled,
}: RuleApplyToProps) {
  const t = useTranslations()

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label id={LABEL_ID}>{t("conversions.rule.apply.label")}</Label>
        <ChoiceChips<ApplyMode>
          label={t("conversions.rule.apply.label")}
          onChange={onModeChange}
          options={[
            {
              value: "this",
              label: t("conversions.rule.apply.thisDestination"),
            },
            {
              value: "choose",
              label: t("conversions.rule.apply.chooseDestinations"),
            },
          ]}
          value={mode}
        />
      </div>

      {mode === "this" && lockedKey === null ? (
        <>
          <span className="sr-only" id={SINGLE_LABEL_ID}>
            {t("conversions.rule.apply.thisDestination")}
          </span>
          <DestinationSelect
            disabled={disabled}
            labelId={SINGLE_LABEL_ID}
            onChange={onSingleChange}
            placeholder={t("conversions.rule.apply.pickDestination")}
            value={singleKey}
          />
        </>
      ) : null}

      {mode === "choose" ? (
        <DestinationMultiSelect
          disabled={disabled}
          labelId={LABEL_ID}
          max={MAX_BATCH_RULE_DESTINATIONS}
          onChange={onChosenChange}
          value={chosen}
        />
      ) : null}
    </div>
  )
}
