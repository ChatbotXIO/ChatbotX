"use client"

import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  type DialogChangeEventDetails,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { Loader2Icon, PlusIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useLocale, useTranslations } from "next-intl"
import { useCallback, useMemo, useState } from "react"
import { toast } from "sonner"
import { createMessengerMessageTemplateAction } from "./actions/create-message-template"
import { messengerTemplateLanguageOptions } from "./components/language-options"
import { MessageTemplateFormFields } from "./message-template-form-fields"
import {
  type CreateMessengerMessageTemplateRequest,
  createMessengerMessageTemplateRequest,
} from "./schema/mutation"

type CreateMessageTemplateDialogProps = {
  workspaceId: string
  integrationMessengerId: string
}

const defaultValues: CreateMessengerMessageTemplateRequest = {
  name: "",
  language: "vi",
  headerType: "none",
  headerText: "",
  headerVariables: [],
  headerImageUrl: undefined,
  body: "",
  bodyVariables: [],
  buttons: [],
}

export function CreateMessageTemplateDialog({
  workspaceId,
  integrationMessengerId,
}: CreateMessageTemplateDialogProps) {
  const t = useTranslations()
  const locale = useLocale()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const defaultLanguage = locale.startsWith("en") ? "en" : "vi"
  const formDefaultValues = useMemo(
    () => ({ ...defaultValues, language: defaultLanguage }),
    [defaultLanguage],
  )

  const boundAction = useMemo(
    () =>
      createMessengerMessageTemplateAction.bind(
        null,
        workspaceId,
        integrationMessengerId,
      ),
    [workspaceId, integrationMessengerId],
  )

  const { form, handleSubmitWithAction, resetFormAndAction } =
    useHookFormAction(
      boundAction,
      zodResolver(createMessengerMessageTemplateRequest),
      {
        actionProps: {
          onSuccess: () => {
            toast.success(
              t("messages.createdSuccess", {
                feature: t("fields.messageTemplate.label"),
              }),
            )
            setOpen(false)
            resetFormAndAction()
            router.refresh()
          },
          onError: ({ error }) => {
            if (error.serverError) {
              toast.error(error.serverError)
            }
            router.refresh()
          },
        },
        formProps: {
          mode: "onChange",
          defaultValues: formDefaultValues,
        },
        errorMapProps: {},
      },
    )

  const resetDialog = useCallback(() => {
    resetFormAndAction()
    form.reset(formDefaultValues)
  }, [form, formDefaultValues, resetFormAndAction])

  const handleOpenChange = useCallback(
    (isOpen: boolean, eventDetails: DialogChangeEventDetails) => {
      if (!isOpen && eventDetails.reason === "outside-press") {
        eventDetails.cancel()
        return
      }

      setOpen(isOpen)
      if (isOpen) {
        form.reset(formDefaultValues)
      } else {
        resetDialog()
      }
    },
    [form, formDefaultValues, resetDialog],
  )

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogTrigger
        render={
          <Button size="sm">
            <PlusIcon className="size-4" />
            {t("messenger.messageTemplate.create.trigger")}
          </Button>
        }
      />
      <DialogContent className="max-h-screen overflow-y-auto sm:max-w-2xl">
        <DialogHeader className="mb-2">
          <DialogTitle>
            {t("actions.createFeature", {
              feature: t("fields.messageTemplate.label"),
            })}
          </DialogTitle>
        </DialogHeader>

        <Form {...form}>
          <form className="space-y-6" onSubmit={handleSubmitWithAction}>
            <div className="grid gap-4">
              <InputField label={t("fields.name.label")} name="name" required />
              <SelectField
                label={t("fields.language.label")}
                name="language"
                options={messengerTemplateLanguageOptions}
                required
              />
            </div>

            <MessageTemplateFormFields workspaceId={workspaceId} />

            <DialogFooter className="gap-2 sm:space-x-0">
              <DialogClose
                render={
                  <Button type="button" variant="outline">
                    {t("actions.cancel")}
                  </Button>
                }
              />
              <Button
                disabled={
                  !form.formState.isValid || form.formState.isSubmitting
                }
                type="submit"
              >
                {form.formState.isSubmitting && (
                  <Loader2Icon className="animate-spin" />
                )}
                {t("actions.confirm")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
