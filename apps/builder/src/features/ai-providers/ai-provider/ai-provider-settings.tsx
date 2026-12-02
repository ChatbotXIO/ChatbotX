"use client"

import type { AiPlatformAgentProvider } from "@chatbotx.io/database/partials"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import type { CredentialScope } from "@/features/platform-credentials/scope"
import {
  PlatformKeyFormFields,
  PlatformKeyFormFooter,
  PlatformKeySettingsCard,
  type PlatformKeySlotView,
  platformKeyFormDefaults,
} from "../platform-key-settings-card"
import { aiPlatformSettingsFormSchema } from "../schema"
import { deleteAiProviderSettingsAction } from "./delete-ai-provider-settings.action"
import { updateAiProviderSettingsAction } from "./update-ai-provider-settings.action"

type AiProviderSettingsProps = {
  scope: CredentialScope
  provider: AiPlatformAgentProvider
  title: string
  view: PlatformKeySlotView
}

/** One AI Agent provider's platform key card. */
export function AiProviderSettings(props: AiProviderSettingsProps) {
  return (
    <PlatformKeySettingsCard
      renderForm={(onClose) => (
        <AiProviderSettingsForm {...props} onClose={onClose} />
      )}
      title={props.title}
      view={props.view}
    />
  )
}

export function AiProviderSettingsForm({
  scope,
  provider,
  title,
  view,
  onClose,
}: AiProviderSettingsProps & { onClose?: () => void }) {
  const t = useTranslations()
  const [policyValid, setPolicyValid] = useState(true)
  const { execute: executeDelete, isPending: isDeleting } = useAction(
    deleteAiProviderSettingsAction.bind(null, scope, provider),
    {
      onSuccess: () => {
        toast.success(t("messages.deletedSuccess", { feature: title }))
        onClose?.()
      },
      onError: ({ error }) =>
        error.serverError && toast.error(error.serverError),
    },
  )

  const { form, handleSubmitWithAction, resetFormAndAction } =
    useHookFormAction(
      updateAiProviderSettingsAction.bind(null, scope, provider),
      zodResolver(aiPlatformSettingsFormSchema),
      {
        actionProps: {
          onSuccess: () => {
            toast.success(t("messages.savedSuccessfully"))
            onClose?.()
          },
          onError: ({ error }) => {
            if (error.serverError) {
              toast.error(error.serverError)
            }
          },
        },
        formProps: {
          mode: "onChange",
          defaultValues: platformKeyFormDefaults(view),
        },
      },
    )

  return (
    <Form {...form}>
      <form className="flex flex-col gap-4" onSubmit={handleSubmitWithAction}>
        <PlatformKeyFormFields
          kind="agent"
          onPolicyValidityChange={setPolicyValid}
          provider={provider}
          scope={scope}
          title={title}
          view={view}
        />
        <PlatformKeyFormFooter
          configured={view.configured}
          isDeleting={isDeleting}
          isSubmitting={form.formState.isSubmitting}
          isValid={form.formState.isValid && policyValid}
          onCancel={() => {
            resetFormAndAction()
            onClose?.()
          }}
          onDelete={() => executeDelete()}
          title={title}
        />
      </form>
    </Form>
  )
}
