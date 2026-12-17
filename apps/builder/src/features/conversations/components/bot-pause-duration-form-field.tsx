"use client"

import { FormFieldWrapper } from "@chatbotx.io/ui/components/form/field-wrapper"
import { useTranslations } from "next-intl"
import { BotPauseDurationField } from "./bot-pause-duration-field"

/**
 * `BotPauseDurationField` bound to a react-hook-form field holding an optional
 * `BotPauseDuration` (`undefined` = the default pause of 1 day). The field
 * shows its own translated error, so the schema's message is hidden.
 */
export function BotPauseDurationFormField({ name }: { name: string }) {
  const t = useTranslations("botPauseDuration")

  return (
    <FormFieldWrapper hideMessage label={t("label")} name={name} required>
      {(field) => (
        <BotPauseDurationField onChange={field.onChange} value={field.value} />
      )}
    </FormFieldWrapper>
  )
}
