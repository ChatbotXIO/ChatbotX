"use client"

import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { useTranslations } from "next-intl"
import { useId } from "react"

type RuleAudienceFieldProps = {
  /** On: the rule sends only for customers who came from an ad. */
  adCustomersOnly: boolean
  onAdCustomersOnlyChange: (adCustomersOnly: boolean) => void
  /** The destination takes only ad customers: the switch stays on, with why. */
  locked: boolean
  disabled?: boolean
}

/** "Who to send for": the rule's audience, apart from what triggers it. */
export function RuleAudienceField({
  adCustomersOnly,
  onAdCustomersOnlyChange,
  locked,
  disabled,
}: RuleAudienceFieldProps) {
  const t = useTranslations()
  const id = useId()
  const headingId = `${id}-heading`
  const descriptionId = `${id}-description`

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1.5">
      <h3 className="font-medium text-sm" id={headingId}>
        {t("conversions.rule.form.audienceHeading")}
      </h3>
      <div className="flex items-start justify-between gap-3 rounded-lg border p-3">
        <div className="flex flex-col gap-1">
          <Label className="font-normal" htmlFor={id}>
            {t("conversions.rule.form.adCustomersOnly")}
          </Label>
          <p className="text-muted-foreground text-xs" id={descriptionId}>
            {t(
              locked
                ? "conversions.rule.apply.rejected.audienceNotSupported"
                : "conversions.rule.form.adCustomersOnlyDescription",
            )}
          </p>
        </div>
        <Switch
          aria-describedby={descriptionId}
          checked={locked || adCustomersOnly}
          disabled={disabled || locked}
          id={id}
          onCheckedChange={onAdCustomersOnlyChange}
        />
      </div>
    </section>
  )
}
