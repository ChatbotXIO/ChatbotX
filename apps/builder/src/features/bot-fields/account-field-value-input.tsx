"use client"

import type { CustomFieldType } from "@chatbotx.io/database/partials"
import {
  DatePickerField,
  DateTimePickerField,
} from "@chatbotx.io/ui/components/form/date-picker-field"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { TextareaField } from "@chatbotx.io/ui/components/form/textarea-field"
import { useTranslations } from "next-intl"
import type { DatePickerProps } from "../workspaces/provider/workspace-display-settings-provider"

type BotFieldValueInputProps = {
  name?: string
  type: CustomFieldType
  saveFormat?: "formatted" | "iso"
  /**
   * Workspace clock preference for the datetime picker (from
   * `useTimeDisplayFormat`). Omitted = 24-hour. Only the display changes; the
   * saved value keeps `saveFormat`.
   */
  datePickerProps?: DatePickerProps
  /** Longest text a short-text value accepts. */
  maxLength?: number
}

export const BotFieldValueInput = ({
  name = "value",
  saveFormat = "formatted",
  type,
  datePickerProps,
  maxLength,
}: BotFieldValueInputProps) => {
  const t = useTranslations()

  switch (type) {
    case "number":
      return (
        <InputField
          name={name}
          placeholder={t("fields.number.placeholder")}
          type="number"
        />
      )
    case "boolean":
      return (
        <SelectField
          name={name}
          options={[
            { label: t("fields.boolean.true"), value: "true" },
            { label: t("fields.boolean.false"), value: "false" },
          ]}
          placeholder={t("fields.boolean.placeholder")}
        />
      )
    case "date": {
      return <DatePickerField name={name} saveFormat={saveFormat} />
    }
    case "datetime": {
      const dateTimeFormat = "yyyy-MM-dd HH:mm"
      return (
        <DateTimePickerField
          dateTimeFormat={dateTimeFormat}
          name={name}
          saveFormat={saveFormat}
          {...datePickerProps}
        />
      )
    }
    case "longText":
      return (
        <TextareaField
          name={name}
          placeholder={t("fields.shortText.placeholder")}
        />
      )
    default:
      return (
        <InputField
          maxLength={maxLength}
          name={name}
          placeholder={t("fields.shortText.placeholder")}
        />
      )
  }
}
