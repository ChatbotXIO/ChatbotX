import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
} from "@chatbotx.io/ui/components/ui/popover"
import {
  isTemporalCustomFieldType,
  resolveTemporalCustomFieldFormValue,
  resolveTemporalCustomFieldSaveFormat,
} from "@chatbotx.io/utils/datetime"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useEffect } from "react"
import { toast } from "sonner"
import { BotFieldValueInput } from "../bot-fields/account-field-value-input"
import { getBrowserTimezone } from "../contact-filter/lib/timezone"
import { useTimeDisplayFormat } from "../workspaces/provider/workspace-display-settings-provider"
import { deleteContactCustomFieldAction } from "./actions/delete-contact-custom-field.action"
import { updateContactFieldAction } from "./actions/update-contact-field.action"
import { updateContactFieldRequest } from "./schema/action"
import type { ContactEditableField, ContactResource } from "./schema/resource"

type EditContactField = {
  workspaceId: string
  contactId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  targetField: ContactEditableField | null
  /** The clicked field value — the popover opens next to it. */
  anchor: HTMLElement | null
  onUpdated?: (
    key: string,
    value: string,
    storedContact?: ContactResource,
  ) => void
  onDeleted?: (key: string) => void
}

const contactInboxIdField = "contactInboxId"

export function EditContactField(props: EditContactField) {
  const {
    workspaceId,
    contactId,
    open,
    onOpenChange,
    targetField,
    anchor,
    onUpdated,
    onDeleted,
  } = props

  const t = useTranslations()
  // This popover only opens from the Inbox contact panel.
  const { datePickerProps } = useTimeDisplayFormat()

  const { form, handleSubmitWithAction, resetFormAndAction } =
    useHookFormAction(
      updateContactFieldAction.bind(null, workspaceId, contactId),
      zodResolver(updateContactFieldRequest),
      {
        actionProps: {
          onSuccess: ({ data }) => {
            toast.success(
              t("messages.updatedSuccess", {
                feature: t("fields.contact.label"),
              }),
            )
            onOpenChange(false)
            onUpdated?.(
              targetField?.key ?? "",
              form.getValues(targetField?.key ?? ""),
              data?.contact,
            )
            resetFormAndAction()
          },
          onError: ({ error }) => {
            if (error.serverError) {
              toast.error(error.serverError)
            }
          },
        },
        formProps: {
          mode: "onChange",
          defaultValues: {},
        },
        errorMapProps: {},
      },
    )

  // The form holds ONLY the opened field (plus what its request needs). Reset
  // instead of setValue, so a field opened and cancelled earlier never stays in
  // the next submit: an empty `phoneNumber` would clear the phone for good.
  useEffect(() => {
    if (!(open && targetField)) {
      form.reset({})
      return
    }
    const value = targetField.formValue ?? targetField.value ?? ""
    form.reset({
      [targetField.key ?? ""]: isTemporalCustomFieldType(targetField.type)
        ? resolveTemporalCustomFieldFormValue(targetField.type, value)
        : value,
      [contactInboxIdField]: targetField.contactInboxId ?? "",
      clientTimezone: getBrowserTimezone(),
    })
  }, [open, targetField, form])

  const { execute: executeDelete, isPending: isDeleting } = useAction(
    deleteContactCustomFieldAction.bind(null, workspaceId),
    {
      onSuccess: () => {
        toast.success(
          t("messages.deletedSuccess", { feature: t("fields.contact.label") }),
        )
        onOpenChange(false)
        onDeleted?.(targetField?.key ?? "")
      },
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
    },
  )

  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverContent
        align="end"
        anchor={anchor}
        className="max-h-[80vh] w-[400px] max-w-[calc(100vw-2rem)] gap-3 overflow-y-auto p-4"
        side="bottom"
      >
        <PopoverHeader>
          <PopoverTitle>
            {targetField?.label ??
              t("messages.editFeature", { feature: t("fields.contact.label") })}
          </PopoverTitle>
        </PopoverHeader>
        <Form {...form}>
          <form
            className="flex flex-col gap-3"
            onSubmit={handleSubmitWithAction}
          >
            {targetField?.options ? (
              <SelectField
                name={targetField.key}
                options={targetField.options}
                placeholder={t("actions.pleaseSelect")}
              />
            ) : (
              <BotFieldValueInput
                datePickerProps={datePickerProps}
                maxLength={targetField?.maxLength}
                name={targetField?.key ?? ""}
                saveFormat={resolveTemporalCustomFieldSaveFormat(
                  targetField?.type ?? "",
                )}
                type={targetField?.type ?? "shortText"}
              />
            )}
            {targetField?.hint && (
              <p className="text-muted-foreground text-xs">
                {targetField.hint}
              </p>
            )}
            {targetField?.contactInboxId && (
              <input
                defaultValue={targetField.contactInboxId}
                type="hidden"
                {...form.register(contactInboxIdField)}
              />
            )}

            <div className="flex items-center gap-2">
              <div className="flex-1">
                {targetField?.isCustomField && (
                  <Button
                    disabled={isDeleting}
                    onClick={() => {
                      executeDelete({
                        ids: [contactId],
                        customFieldId: targetField?.key ?? "",
                      })
                    }}
                    size="sm"
                    type="button"
                    variant="destructive"
                  >
                    {isDeleting && <Loader2Icon className="animate-spin" />}
                    {t("actions.delete")}
                  </Button>
                )}
              </div>
              <Button
                onClick={() => onOpenChange(false)}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t("actions.cancel")}
              </Button>
              <Button
                disabled={
                  !form.formState.isValid ||
                  form.formState.isSubmitting ||
                  isDeleting
                }
                size="sm"
                type="submit"
              >
                {(form.formState.isSubmitting || isDeleting) && (
                  <Loader2Icon className="animate-spin" />
                )}
                {t("actions.confirm")}
              </Button>
            </div>
          </form>
        </Form>
      </PopoverContent>
    </Popover>
  )
}
