"use client"

import type { ChannelType } from "@chatbotx.io/database/partials"
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@chatbotx.io/ui/components/ui/form"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { useFormContext } from "react-hook-form"
import { CharacterCounter } from "@/components/character-counter"
import { TiptapEditor } from "./tiptap-editor"

export type TiptapEditorFieldProps = {
  label?: string
  name: string
  required?: boolean
  placeholder?: string
  formItemClassName?: string
  showEmojiPicker?: boolean
  enableEmoji?: boolean
  channels?: ChannelType[]
  includeCouponVariables?: boolean
  includePipelineVariables?: boolean
  /** Adds the `{{post.*}}` / `{{comment.*}}` group of a post-comment trigger run. */
  includePostCommentVariables?: boolean
  includeRawCustomFieldVariables?: boolean
  includeBotFieldVariables?: boolean
  description?: string
  /** When set, renders a live `used/limit` character counter below the editor. */
  maxLength?: number
  /** Suppress the inline error message (e.g. when the parent shows it translated). */
  hideMessage?: boolean
  /** The node's channel, passed by the host; the field does no form lookup. */
  channel?: string | null
  /** Opt in to the formatting toolbar and channel note (message text fields). */
  textFormatting?: boolean
}

export const TiptapEditorField = ({
  name,
  description,
  label,
  required = false,
  formItemClassName,
  placeholder,
  channels,
  includeCouponVariables = false,
  includePipelineVariables = false,
  includePostCommentVariables = false,
  includeRawCustomFieldVariables = false,
  includeBotFieldVariables = false,
  showEmojiPicker = true,
  enableEmoji = true,
  maxLength,
  hideMessage = false,
  channel,
  textFormatting = false,
}: TiptapEditorFieldProps) => {
  const { control, getValues } = useFormContext()
  const t = useTranslations("fields")

  const [initValue, setInitValue] = useState<string | undefined>(undefined)

  useEffect(() => {
    const initValue = getValues(name)
    setInitValue(initValue)
  }, [getValues, name])

  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem className={cn("w-full", formItemClassName)}>
          {label ? (
            <FormLabel className="flex gap-1">
              {label}
              {!required && (
                <span className="self-start font-normal text-xxs">
                  {t("optionalHint")}
                </span>
              )}
            </FormLabel>
          ) : null}
          <FormControl>
            <TiptapEditor
              channel={channel}
              channels={channels}
              enableEmoji={enableEmoji}
              includeBotFieldVariables={includeBotFieldVariables}
              includeCouponVariables={includeCouponVariables}
              includePipelineVariables={includePipelineVariables}
              includePostCommentVariables={includePostCommentVariables}
              includeRawCustomFieldVariables={includeRawCustomFieldVariables}
              initValue={initValue}
              onChange={field.onChange}
              placeholder={placeholder}
              showEmojiPicker={showEmojiPicker}
              textFormatting={textFormatting}
              toolbarEnd={
                maxLength ? (
                  <CharacterCounter
                    className={textFormatting ? "text-[11px]" : undefined}
                    max={maxLength}
                    value={field.value}
                    variant={textFormatting ? "default" : "inverted"}
                  />
                ) : null
              }
            />
          </FormControl>
          {description ? (
            <FormDescription>{description}</FormDescription>
          ) : null}
          {hideMessage ? null : <FormMessage />}
        </FormItem>
      )}
    />
  )
}
