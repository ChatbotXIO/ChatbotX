"use client"

import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  useFormField,
} from "@chatbotx.io/ui/components/ui/form"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { useTranslations } from "next-intl"
import { useFormContext, useWatch } from "react-hook-form"
import { TAG_POSITION_MAX } from "./schema/action"
import {
  TAG_DIALOG_FIELD_CLASS,
  TAG_DIALOG_INPUT_CLASS,
} from "./tag-dialog-styles"

type TagPositionFormValues = { position?: number | null }

/** An empty box means "no position", which the schema stores as null. */
export const parseTagPositionInput = (raw: string): number | null => {
  const trimmed = raw.trim()
  return trimmed === "" ? null : Number(trimmed)
}

/**
 * The field's error, worded for people: the schema's own message ("Too small:
 * expected number to be >=1") is for API callers. Same id and look as
 * `FormMessage`, so the input's `aria-describedby` still points at it.
 */
function TagPositionError() {
  const t = useTranslations("tagPosition")
  const { error, formMessageId } = useFormField()
  if (!error) {
    return null
  }
  return (
    <p
      className="text-destructive text-sm"
      data-slot="form-message"
      id={formMessageId}
    >
      {t("invalid", { max: TAG_POSITION_MAX })}
    </p>
  )
}

/**
 * The tag's display position, shared by the create and edit dialogs. Left
 * empty, the tag has none and is listed after the positioned ones. It is not
 * template content, so it stays editable on a View-only copy.
 *
 * Written with `setValue`, like the color field: the box holds a string and
 * the form a number, so `field.onChange` would leave `isValid` stale after the
 * first keystroke and keep the save button disabled.
 */
export function TagPositionField() {
  const t = useTranslations("tagPosition")
  const { control, setValue } = useFormContext<TagPositionFormValues>()
  const position = useWatch({ control, name: "position" })

  return (
    <FormField
      control={control}
      name="position"
      render={({ field }) => (
        <FormItem className={TAG_DIALOG_FIELD_CLASS}>
          <FormLabel>{t("label")}</FormLabel>
          <FormControl>
            <Input
              className={TAG_DIALOG_INPUT_CLASS}
              inputMode="numeric"
              max={TAG_POSITION_MAX}
              min={1}
              name={field.name}
              onBlur={field.onBlur}
              onChange={(event) =>
                setValue(
                  "position",
                  parseTagPositionInput(event.target.value),
                  {
                    shouldDirty: true,
                    shouldValidate: true,
                  },
                )
              }
              placeholder={t("placeholder")}
              step={1}
              type="number"
              value={position ?? ""}
            />
          </FormControl>
          <FormDescription className="text-xs leading-4">
            {t("hint")}
          </FormDescription>
          <TagPositionError />
        </FormItem>
      )}
    />
  )
}
