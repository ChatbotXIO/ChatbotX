"use client"

import { aiEditImageSchema } from "@chatbotx.io/flow-config"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { zodResolver } from "@hookform/resolvers/zod"
import { useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { useForm, useFormContext, useWatch } from "react-hook-form"
import { TiptapEditorField } from "@/components/tiptap/tiptap-editor-field"
import { getAiProviderLabelKey } from "@/features/ai-agents/lib/ai-provider-label"
import { CustomFieldSelect } from "@/features/custom-fields/custom-field-select"
import { usePlatformModelFilter } from "@/features/integration-ai/components/platform-model-filter"
import { AIModelSelect } from "../../ai-generate-image/components/ai-model-select"

type AIEditImageDialogProps = {
  parentName: string
}

export const AIEditImageDialog = ({ parentName }: AIEditImageDialogProps) => {
  const t = useTranslations()
  const [open, setOpen] = useState(false)

  const {
    control,
    getValues: getParentValues,
    setValue: setParentValue,
  } = useFormContext()
  const provider = useWatch({ name: `${parentName}.provider`, control })
  // On the platform key the model must be one the key's policy enabled, so
  // the picker appears; on an own key the step keeps its default model.
  const { allowed } = usePlatformModelFilter(provider, "imageEdit")

  const form = useForm({
    resolver: zodResolver(aiEditImageSchema),
    defaultValues: getParentValues(parentName),
  })

  useEffect(() => {
    if (!open) {
      return
    }
    form.reset(getParentValues(parentName))
  }, [open, parentName, form, getParentValues])

  const handleSubmit = form.handleSubmit((values) => {
    const currentValues = getParentValues(parentName)

    setParentValue(parentName, {
      ...currentValues,
      ...values,
      provider: provider ?? currentValues.provider,
    })

    setOpen(false)
  })

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger
        render={
          <Button size="sm" type="button" variant="outline">
            {t("actions.edit")}
          </Button>
        }
      />
      <DialogContent aria-describedby={undefined} className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="capitalize">
            {t("fields.flows.aiEditImage", {
              aiName: t(getAiProviderLabelKey(provider)),
            })}
          </DialogTitle>
          <DialogDescription />
        </DialogHeader>

        <Form {...form}>
          <form className="flex flex-col space-y-6" onSubmit={handleSubmit}>
            <div className="flex max-h-[calc(100vh-200px)] flex-col space-y-6 overflow-y-auto">
              {allowed && (
                <AIModelSelect
                  capability="imageEdit"
                  name="model"
                  provider={provider}
                  required
                />
              )}
              <CustomFieldSelect
                allowCreate={false}
                includeReserved={false}
                label={t("fields.aiEditImage.inputFieldId.label")}
                name="inputFieldId"
                required
              />

              <TiptapEditorField
                label={t("fields.userMessage.label")}
                name="prompt"
                required
              />

              <CustomFieldSelect
                allowCreate={true}
                includeBotFields
                includeReserved={false}
                label={t("fields.outputFieldId.label")}
                name="outputFieldId"
                required
              />
            </div>

            <DialogFooter className="flex items-end">
              <DialogClose
                render={
                  <Button size="sm" type="button" variant="ghost">
                    {t("actions.cancel")}
                  </Button>
                }
              />
              <Button size="sm" type="submit">
                {t("actions.confirm")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
