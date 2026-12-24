"use client"

import { aiChatProviders, openaiCompatiblePresetConfigs } from "@chatbotx.io/ai"
import {
  aiMessageRoles,
  isAiPlatformModelConfig,
} from "@chatbotx.io/database/partials"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { SliderField } from "@chatbotx.io/ui/components/form/slider-field"
import { SwitchField } from "@chatbotx.io/ui/components/form/switch-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import {
  Loader2Icon,
  PlusIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useMemo, useState } from "react"
import { useFieldArray } from "react-hook-form"
import { toast } from "sonner"
import { PlainTextEditorField } from "@/components/tiptap/plain-text-editor-field"
import { createAIAgentAction } from "@/features/ai-agents/actions/create.action"
import { getAiProviderLabelKey } from "@/features/ai-agents/lib/ai-provider-label"
import {
  type CreateAIAgentRequest,
  createAIAgentRequest,
} from "@/features/ai-agents/schema/action"
import type { AiPlatformStatusResource } from "@/features/ai-platform/schema/public"
import { AIToolMultiSelect } from "@/features/ai-tools/components/ai-tool-multi-select"
import type { IntegrationOpenaiCompatibleResource } from "@/features/integration-openai-compatible/schema/resource"
import {
  AIActionsField,
  type AIAgentActionOptions,
} from "./components/ai-actions-field"
import {
  AiAgentPlatformModelField,
  buildAgentPlatformModels,
} from "./components/ai-platform-model-field"
import { WebSearchAuthorizedDomainsField } from "./components/web-search-authorized-domains-field"
import {
  buildOpenaiCompatibleAgentModels,
  getOpenaiCompatibleIntegrationLabel,
  isOpenaiCompatibleAgentModel,
  shouldUseCustomOpenaiCompatibleModelInput,
} from "./openai-compatible-models"

type CreateAIAgentDialogProps = {
  workspaceId: string
  aiPlatform: AiPlatformStatusResource
  openaiCompatibleIntegrations: IntegrationOpenaiCompatibleResource[]
  actionOptions: AIAgentActionOptions
  onSuccess?: () => void
}

export function CreateAIAgentDialog({
  workspaceId,
  aiPlatform,
  openaiCompatibleIntegrations,
  actionOptions,
  onSuccess,
}: CreateAIAgentDialogProps) {
  const [open, setOpen] = useState(false)

  const t = useTranslations()

  const {
    form,
    handleSubmitWithAction,
    resetFormAndAction,
    form: { control },
  } = useHookFormAction(
    createAIAgentAction.bind(null, workspaceId),
    zodResolver(createAIAgentRequest),
    {
      actionProps: {
        onSuccess: () => {
          toast.success(
            t("messages.createdSuccess", {
              feature: t("fields.aiAgent.label"),
            }),
          )

          setOpen(false)
          resetFormAndAction()
          onSuccess?.()
        },
        onError: ({ error }) => {
          if (error.serverError) {
            toast.error(error.serverError)
          }
        },
      },
      formProps: {
        mode: "onChange",
        defaultValues: {
          name: "",
          prompt: "",
          isDefault: false,
          isRichResponse: false,
          messages: [],
          models: [
            ...buildAgentPlatformModels(aiPlatform),
            ...aiChatProviders.map((provider) => ({
              provider: provider.provider,
              model: provider.defaultModel,
            })),
            ...buildOpenaiCompatibleAgentModels({
              integrations: openaiCompatibleIntegrations,
            }),
          ] as CreateAIAgentRequest["models"],
          temperature: 0.4,
          maxOutputTokens: 2048,
          tools: [],
          webSearchAuthorizedDomains: [],
          actionPrompt: "",
          actionRules: [],
        },
      },
      errorMapProps: {},
    },
  )

  const {
    fields: messageFields,
    append: appendMessage,
    remove: removeMessage,
  } = useFieldArray({
    control,
    name: "messages",
  })
  const { fields: modelFields } = useFieldArray({
    control,
    name: "models",
  })

  const messageRoleOptions = useMemo(
    () => [
      { label: "User", value: aiMessageRoles.enum.user },
      { label: "Assistant", value: aiMessageRoles.enum.assistant },
    ],
    [],
  )

  const addOptions = () => {
    const lastRole: string =
      messageFields.at(-1)?.role || aiMessageRoles.enum.assistant
    appendMessage({
      role:
        lastRole === aiMessageRoles.enum.user
          ? aiMessageRoles.enum.assistant
          : aiMessageRoles.enum.user,
      content: "",
    })
  }

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger
        render={
          <Button size="sm">
            <PlusIcon />
            {t("actions.createFeature", {
              feature: t("fields.aiAgent.label"),
            })}
          </Button>
        }
      />
      <DialogContent className="max-h-screen overflow-y-scroll lg:max-w-5xl">
        <DialogHeader>
          <DialogTitle>
            {t("messages.createFeature", {
              feature: t("fields.aiAgent.label"),
            })}
          </DialogTitle>
          <DialogDescription />
        </DialogHeader>

        <Form {...form}>
          <form
            className="flex flex-1 flex-col space-y-6"
            onSubmit={handleSubmitWithAction}
          >
            <InputField label={t("fields.name.label")} name="name" required />

            <div>
              <div className="flex items-center gap-4">
                <div className="min-w-0 flex-1 font-medium text-sm">
                  {t("fields.instructions.label")}
                </div>
                <Popover>
                  <PopoverTrigger
                    render={
                      <Button
                        aria-label={t("actions.moreSettings")}
                        className="shrink-0"
                        size="icon"
                        type="button"
                        variant="ghost"
                      >
                        <SlidersHorizontalIcon aria-hidden className="size-4" />
                      </Button>
                    }
                  />
                  <PopoverContent
                    align="start"
                    className="flex w-[340px] flex-col gap-6 overflow-y-auto overscroll-contain p-4"
                    side="right"
                    style={{
                      maxHeight:
                        "min(calc(var(--available-height) - 1rem), calc(100vh - 2rem))",
                    }}
                  >
                    {modelFields.map((field, index) => {
                      if (isAiPlatformModelConfig(field)) {
                        return (
                          <AiAgentPlatformModelField
                            key={field.id}
                            name={`models.${index}.model`}
                            status={aiPlatform}
                          />
                        )
                      }
                      if (isOpenaiCompatibleAgentModel(field)) {
                        const integration = openaiCompatibleIntegrations.find(
                          (item) => item.id === field.integrationId,
                        )
                        const presetConfig = integration
                          ? openaiCompatiblePresetConfigs[
                              integration.preset as keyof typeof openaiCompatiblePresetConfigs
                            ]
                          : undefined
                        const providerLabel = integration
                          ? getOpenaiCompatibleIntegrationLabel(integration)
                          : t("openaiCompatible.provider")
                        const label = `${providerLabel} ${t("fields.model.label")}`
                        if (
                          shouldUseCustomOpenaiCompatibleModelInput(
                            presetConfig,
                          )
                        ) {
                          return (
                            <InputField
                              key={field.id}
                              label={label}
                              name={`models.${index}.model`}
                              required
                            />
                          )
                        }
                        return (
                          <SelectField
                            key={field.id}
                            label={label}
                            name={`models.${index}.model`}
                            options={presetConfig?.modelOptions ?? []}
                            required
                          />
                        )
                      }

                      const provider = aiChatProviders.find(
                        (item) => item.provider === field.provider,
                      )
                      if (!provider) {
                        return null
                      }
                      return (
                        <SelectField
                          key={field.id}
                          label={`${t(getAiProviderLabelKey(provider.provider))} ${t("fields.model.label")}`}
                          name={`models.${index}.model`}
                          options={provider.modelOptions}
                          required
                        />
                      )
                    })}

                    <SliderField
                      label={t("fields.temperature.label")}
                      max={2}
                      min={0}
                      name="temperature"
                      step={0.1}
                    />

                    <SliderField
                      label={t("fields.maxOutputTokens.label")}
                      max={32_768}
                      min={1}
                      name="maxOutputTokens"
                      step={1}
                    />
                  </PopoverContent>
                </Popover>
              </div>

              <PlainTextEditorField includeBotFieldVariables name="prompt" />
            </div>

            <div className="flex flex-col gap-3">
              <div className="font-medium text-sm">
                {t("fields.messages.label")}
              </div>

              {messageFields.map((item, index) => (
                <div
                  className="relative rounded-md border border-input"
                  key={item.id}
                >
                  <div className="absolute start-3 top-3">
                    <SelectField
                      name={`messages.${index}.role`}
                      options={messageRoleOptions}
                    />
                  </div>
                  <div className="ps-3 pe-12 pt-14 pb-3">
                    {/* No bot-field variables here: the runner interpolates
                        only `prompt` — configured messages reach the model
                        verbatim, so a token would never resolve. */}
                    <PlainTextEditorField name={`messages.${index}.content`} />
                  </div>
                  <Button
                    aria-label={t("actions.delete")}
                    className="absolute end-1 top-1"
                    onClick={() => removeMessage(index)}
                    size="icon"
                    type="button"
                    variant="ghost"
                  >
                    <XIcon aria-hidden size={20} />
                  </Button>
                </div>
              ))}

              <Button
                className="w-28"
                onClick={addOptions}
                size="sm"
                type="button"
                variant="outline"
              >
                <PlusIcon aria-hidden />
                {t("actions.addMore")}
              </Button>
            </div>

            <AIToolMultiSelect name="tools" />
            <WebSearchAuthorizedDomainsField />
            <AIActionsField options={actionOptions} />
            <div>
              <div className="flex items-center gap-3">
                <Label>{t("fields.isRichResponse.label")}</Label>
                <SwitchField formItemClassName="w-auto" name="isRichResponse" />
              </div>
              <p className="wrap-break-words mt-1.5 text-muted-foreground text-sm">
                {t("fields.isRichResponse.description")}
              </p>
            </div>

            <DialogFooter className="justify-end gap-2 sm:gap-2">
              <Button
                onClick={() => setOpen(false)}
                type="button"
                variant="ghost"
              >
                {t("actions.cancel")}
              </Button>
              <Button
                disabled={
                  !form.formState.isValid || form.formState.isSubmitting
                }
                type="submit"
              >
                {form.formState.isSubmitting && (
                  <Loader2Icon aria-hidden className="animate-spin" />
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
