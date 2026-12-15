"use client"

import type { CommentSaveToCustomFields } from "@chatbotx.io/database/partials"
import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import { SwitchField } from "@chatbotx.io/ui/components/form/switch-field"
import { FormLabel } from "@chatbotx.io/ui/components/ui/form"
import { useTranslations } from "next-intl"
import { useCustomFieldSelectOptions } from "@/features/custom-fields/provider/custom-field-hook"

const SAVE_FIELD_LABEL_KEYS = {
  commentText: "commentAutomation.saveToCustomFields.commentText",
  phoneNumber: "commentAutomation.saveToCustomFields.phoneNumber",
  commentId: "commentAutomation.saveToCustomFields.commentId",
  postId: "commentAutomation.saveToCustomFields.postId",
} as const satisfies Record<keyof CommentSaveToCustomFields, string>

/**
 * The "already has a phone number" switches and the save-to-contact options.
 * The private-reply switches are hidden where the channel has no private
 * reply (Threads).
 */
export function PhoneAndSaveOptionsField({
  supportsPrivateReply,
}: {
  supportsPrivateReply: boolean
}) {
  const t = useTranslations()
  const customFieldOptions = useCustomFieldSelectOptions()

  return (
    <div className="space-y-3 border-t pt-4">
      <FormLabel>{t("commentAutomation.phoneOptions.title")}</FormLabel>
      <SwitchField
        label={t(
          "commentAutomation.phoneOptions.skipPublicReplyIfContactHasPhone",
        )}
        name="options.skipPublicReplyIfContactHasPhone"
      />
      {supportsPrivateReply && (
        <>
          <SwitchField
            label={t(
              "commentAutomation.phoneOptions.skipPrivateReplyIfContactHasPhone",
            )}
            name="options.skipPrivateReplyIfContactHasPhone"
          />
          <SwitchField
            label={t(
              "commentAutomation.phoneOptions.skipPrivateReplyIfCommentHasPhone",
            )}
            name="options.skipPrivateReplyIfCommentHasPhone"
          />
        </>
      )}
      <SwitchField
        description={t(
          "commentAutomation.phoneOptions.savePhoneToContactDescription",
        )}
        descriptionType="tooltip"
        label={t("commentAutomation.phoneOptions.savePhoneToContact")}
        name="options.savePhoneToContact"
      />

      <div className="space-y-2 border-t pt-4">
        <FormLabel>{t("commentAutomation.saveToCustomFields.title")}</FormLabel>
        <p className="text-muted-foreground text-sm">
          {t("commentAutomation.saveToCustomFields.description")}
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          {(
            Object.keys(
              SAVE_FIELD_LABEL_KEYS,
            ) as (keyof CommentSaveToCustomFields)[]
          ).map((key) => (
            <ComboboxField
              clearLabel={t("commentAutomation.saveToCustomFields.none")}
              emptyText={t("actions.noRecordFound")}
              emptyValue={undefined}
              key={key}
              label={t(SAVE_FIELD_LABEL_KEYS[key])}
              name={`options.saveToCustomFields.${key}`}
              options={customFieldOptions}
              placeholder={t("commentAutomation.saveToCustomFields.none")}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
