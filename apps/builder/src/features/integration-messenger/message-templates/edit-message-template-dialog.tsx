"use client"

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  type DialogChangeEventDetails,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { useQueryClient } from "@tanstack/react-query"
import { Loader2Icon, TriangleAlertIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useMemo } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { updateMessengerMessageTemplateAction } from "./actions/update-message-template"
import { messengerTemplateComponentsToForm } from "./lib/template-form-values"
import { MessageTemplateFormFields } from "./message-template-form-fields"
import { updateMessengerMessageTemplateRequest } from "./schema/mutation"
import type { MessengerMessageTemplateResource } from "./schema/resource"

type EditMessageTemplateDialogProps = {
  workspaceId: string
  /** The template being edited, or null when the dialog is closed. */
  template: MessengerMessageTemplateResource | null
  onClose: () => void
}

function EditMessageTemplateForm({
  workspaceId,
  template,
  onClose,
}: Omit<EditMessageTemplateDialogProps, "template"> & {
  template: MessengerMessageTemplateResource
}) {
  const t = useTranslations()
  const router = useRouter()
  const queryClient = useQueryClient()
  const initialValues = useMemo(
    () => messengerTemplateComponentsToForm(template.components),
    [template.components],
  )
  const boundAction = useMemo(
    () =>
      updateMessengerMessageTemplateAction.bind(null, workspaceId, template.id),
    [workspaceId, template.id],
  )
  // On success and on error alike: Meta may have taken the edit before the
  // local sync failed, so the cached lists cannot be trusted either way.
  const refreshLists = () => {
    queryClient.invalidateQueries({
      queryKey: orpc.messengerMessageTemplateAPIs.key(),
    })
    router.refresh()
  }
  const { form, handleSubmitWithAction } = useHookFormAction(
    boundAction,
    zodResolver(updateMessengerMessageTemplateRequest),
    {
      actionProps: {
        onSuccess: () => {
          toast.success(
            t("messages.updatedSuccess", {
              feature: t("fields.messageTemplate.label"),
            }),
          )
          onClose()
          refreshLists()
        },
        onError: ({ error }) => {
          if (error.serverError) {
            toast.error(error.serverError)
          }
          refreshLists()
        },
      },
      formProps: {
        mode: "onChange",
        defaultValues: initialValues ?? undefined,
      },
      errorMapProps: {},
    },
  )
  const storedImageUrl = initialValues?.headerImageUrl

  return (
    <Form {...form}>
      <form className="space-y-6" onSubmit={handleSubmitWithAction}>
        <div className="grid gap-4 text-sm sm:grid-cols-2">
          <div>
            <div className="text-muted-foreground">
              {t("fields.name.label")}
            </div>
            <div className="font-medium">{template.name}</div>
          </div>
          <div>
            <div className="text-muted-foreground">
              {t("fields.language.label")}
            </div>
            <div className="font-medium">{template.language}</div>
          </div>
        </div>

        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>
            {t("messenger.messageTemplate.edit.warningTitle")}
          </AlertTitle>
          <AlertDescription>
            {t("messenger.messageTemplate.edit.warning")}
          </AlertDescription>
        </Alert>

        <MessageTemplateFormFields
          initialImage={
            storedImageUrl ? { name: template.name, url: storedImageUrl } : null
          }
          workspaceId={workspaceId}
        />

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
              !(form.formState.isValid && form.formState.isDirty) ||
              form.formState.isSubmitting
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
  )
}

/**
 * Edits an APPROVED, REJECTED or PAUSED template: the same component fields as
 * the create dialog, prefilled from the stored components, with the name and
 * language fixed. Meta puts the edited template back in review.
 */
export function EditMessageTemplateDialog({
  workspaceId,
  template,
  onClose,
}: EditMessageTemplateDialogProps) {
  const t = useTranslations()
  const handleOpenChange = (
    isOpen: boolean,
    eventDetails: DialogChangeEventDetails,
  ) => {
    if (!isOpen && eventDetails.reason === "outside-press") {
      eventDetails.cancel()
      return
    }
    if (!isOpen) {
      onClose()
    }
  }

  return (
    <Dialog onOpenChange={handleOpenChange} open={template !== null}>
      <DialogContent className="max-h-screen overflow-y-auto sm:max-w-2xl">
        <DialogHeader className="mb-2">
          <DialogTitle>
            {t("actions.editFeature", {
              feature: t("fields.messageTemplate.label"),
            })}
          </DialogTitle>
        </DialogHeader>
        {template && (
          <EditMessageTemplateForm
            key={template.id}
            onClose={onClose}
            template={template}
            workspaceId={workspaceId}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
