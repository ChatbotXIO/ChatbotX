"use client"

import { aiGenerateImageSchema } from "@chatbotx.io/flow-config"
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
import { AiPlatformImageSizeSelect } from "@/features/ai-platform/components/ai-platform-image-size-select"
import { AiPlatformModelSelect } from "@/features/ai-platform/components/ai-platform-model-select"
import { AiPlatformWarningBadge } from "@/features/ai-platform/components/ai-platform-warning-badge"
import { useAiPlatformStatus } from "@/features/ai-platform/hooks/use-ai-platform-status"
import { CustomFieldSelect } from "@/features/custom-fields/custom-field-select"
import { QualitySelect, SizeSelect } from "../constants"
import { AIModelSelect } from "./ai-model-select"

type AIModelDialogProps = {
  parentName: string
}

export const AIModelDialog = ({ parentName }: AIModelDialogProps) => {
  const t = useTranslations()
  const [open, setOpen] = useState(false)

  const {
    control,
    getValues: getParentValues,
    setValue: setParentValue,
  } = useFormContext()

  const form = useForm({
    resolver: zodResolver(aiGenerateImageSchema),
    defaultValues: getParentValues(parentName),
  })
  const provider = useWatch({ name: `${parentName}.provider`, control })
  const model = useWatch({ control: form.control, name: "model" })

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

  const isAiPlatform = provider === "aiPlatform"
  const { data: aiPlatformStatus } = useAiPlatformStatus()
  // On the AI Platform the quality is read only when OpenAI is active.
  const isOpenAI = isAiPlatform
    ? aiPlatformStatus?.provider === "openai"
    : provider === "openai"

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
            {t("fields.flows.aiGenerateImage", {
              aiName: t(getAiProviderLabelKey(provider)),
            })}
          </DialogTitle>
          <DialogDescription />
        </DialogHeader>

        <Form {...form}>
          <form className="flex flex-col space-y-6" onSubmit={handleSubmit}>
            <div className="flex max-h-[calc(100vh-200px)] flex-col space-y-6 overflow-y-auto">
              {isAiPlatform ? (
                <>
                  <AiPlatformWarningBadge
                    capability="imageGenerate"
                    model={model}
                  />
                  <AiPlatformModelSelect
                    capability="imageGenerate"
                    name="model"
                  />
                </>
              ) : (
                <AIModelSelect name="model" provider={provider} required />
              )}

              <TiptapEditorField
                label={t("fields.userMessage.label")}
                name="prompt"
                required
              />

              {isOpenAI && <QualitySelect name="quality" />}

              {isAiPlatform ? (
                <AiPlatformImageSizeSelect name="size" />
              ) : (
                <SizeSelect
                  model={model ?? ""}
                  name="size"
                  provider={provider}
                />
              )}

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
