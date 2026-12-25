"use client"

import {
  aiGenerateTextSchema,
  MUSE_MAX_TEMPERATURE,
} from "@chatbotx.io/flow-config"
import { InputNumberField } from "@chatbotx.io/ui/components/form/input-number-field"
import { SwitchField } from "@chatbotx.io/ui/components/form/switch-field"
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
import { useState } from "react"
import { useForm, useFormContext, useWatch } from "react-hook-form"
import { TiptapEditorField } from "@/components/tiptap/tiptap-editor-field"
import { getAiProviderLabelKey } from "@/features/ai-agents/lib/ai-provider-label"
import { AiPlatformModelSelect } from "@/features/ai-platform/components/ai-platform-model-select"
import { AiPlatformWarningBadge } from "@/features/ai-platform/components/ai-platform-warning-badge"
import { AIToolMultiSelect } from "@/features/ai-tools/components/ai-tool-multi-select"
import { CustomFieldSelect } from "@/features/custom-fields/custom-field-select"
import { AIModelSelect } from "./ai-model-select"
import { OpenaiCompatibleModelFields } from "./openai-compatible-model-fields"

type AIModelDialogProps = {
  parentName: string
}

export const AIModelDialog = ({ parentName }: AIModelDialogProps) => {
  const t = useTranslations()
  const [open, setOpen] = useState(false)

  const { control, getValues, setValue } = useFormContext()
  const provider = useWatch({ name: `${parentName}.provider`, control })

  const form = useForm({
    resolver: zodResolver(aiGenerateTextSchema),
    defaultValues: getValues(parentName),
  })

  const handleSubmit = form.handleSubmit((values) => {
    const currentValues = getValues(parentName)

    setValue(parentName, {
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
            {t("fields.flows.aiGenerateText", {
              aiName: t(getAiProviderLabelKey(provider)),
            })}
          </DialogTitle>
          <DialogDescription />
        </DialogHeader>

        <Form {...form}>
          <form className="flex flex-col space-y-6" onSubmit={handleSubmit}>
            <div className="flex max-h-[calc(100vh-200px)] flex-col space-y-6 overflow-y-auto">
              {provider === "aiPlatform" && (
                <AiPlatformWarningBadge
                  capability="chat"
                  model={form.watch("model")}
                />
              )}
              {provider === "openaiCompatible" && (
                <OpenaiCompatibleModelFields />
              )}
              {provider === "aiPlatform" && (
                <AiPlatformModelSelect capability="chat" name="model" />
              )}
              {provider !== "openaiCompatible" && provider !== "aiPlatform" && (
                <AIModelSelect name="model" provider={provider} required />
              )}

              <TiptapEditorField
                label={t("fields.prompt.label")}
                name="system"
                placeholder={t("fields.prompt.placeholder")}
              />

              <TiptapEditorField
                label={t("fields.userMessage.label")}
                name="text"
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

              <AIToolMultiSelect name="tools" />

              <SwitchField
                formItemClassName="flex flex-row items-center justify-between rounded-lg border p-3"
                label={t("fields.rememberConversation.label")}
                name="remember"
              />

              <InputNumberField
                label={t("fields.temperature.label")}
                max={provider === "muse" ? MUSE_MAX_TEMPERATURE : 2}
                min={0}
                name="temperature"
                required
                stepper={0.1}
              />

              <InputNumberField
                label={t("fields.maxOutputTokens.label")}
                max={4096}
                min={250}
                name="maxOutputTokens"
                required
                stepper={1}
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
