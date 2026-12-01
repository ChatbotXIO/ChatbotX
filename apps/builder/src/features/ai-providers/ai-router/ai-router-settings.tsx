"use client"

import type { AiPlatformRouterProvider } from "@chatbotx.io/database/partials"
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
import { deleteAiRouterSettingsAction } from "./delete-ai-router-settings.action"
import { updateAiRouterSettingsAction } from "./update-ai-router-settings.action"

type AiRouterSettingsProps = {
  scope: CredentialScope
  providerKind: AiPlatformRouterProvider
  title: string
  view: PlatformKeySlotView
}

/** One AI Router provider's platform key card (key checked by a conformance test). */
export function AiRouterSettings(props: AiRouterSettingsProps) {
  return (
    <PlatformKeySettingsCard
      renderForm={(onClose) => (
        <AiRouterSettingsForm {...props} onClose={onClose} />
      )}
      title={props.title}
      view={props.view}
    />
  )
}

export function AiRouterSettingsForm({
  scope,
  providerKind,
  title,
  view,
  onClose,
}: AiRouterSettingsProps & { onClose?: () => void }) {
  const t = useTranslations()
  const [policyValid, setPolicyValid] = useState(true)
  const { execute: executeDelete, isPending: isDeleting } = useAction(
    deleteAiRouterSettingsAction.bind(null, scope, providerKind),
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
      updateAiRouterSettingsAction.bind(null, scope, providerKind),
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
          kind="router"
          onPolicyValidityChange={setPolicyValid}
          provider={providerKind}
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
