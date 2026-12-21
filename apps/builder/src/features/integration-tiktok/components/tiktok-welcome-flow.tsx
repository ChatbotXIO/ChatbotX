"use client"

import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useForm } from "react-hook-form"
import { toast } from "sonner"
import { useFlowSelectOptions } from "@/features/flows/provider/flow-hook"
import { useWorkspaceId } from "@/hooks/routing"
import { updateTiktokWelcomeFlowAction } from "../actions/welcome-flow.action"
import type { IntegrationTiktokResource } from "../schema/resource"

type WelcomeFlowForm = { welcomeFlowId: string | null }

/**
 * Picks the flow sent to a contact's first message on one TikTok account.
 * Saves on every pick; on failure the picker goes back to the saved value.
 */
export function TiktokWelcomeFlow({
  integrationTiktok,
}: {
  integrationTiktok: IntegrationTiktokResource
}) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const flowOptions = useFlowSelectOptions()
  const form = useForm<WelcomeFlowForm>({
    defaultValues: { welcomeFlowId: integrationTiktok.welcomeFlowId ?? null },
  })

  const { execute, isPending } = useAction(
    updateTiktokWelcomeFlowAction.bind(null, workspaceId, integrationTiktok.id),
    {
      onSuccess: ({ data }) => {
        form.reset({ welcomeFlowId: data?.welcomeFlowId ?? null })
        toast.success(
          t("messages.updatedSuccess", {
            feature: t("fields.welcomeFlowId.label"),
          }),
        )
      },
      onError: ({ error }) => {
        form.reset()
        toast.error(error.serverError ?? t("messages.unknownError"))
      },
    },
  )

  return (
    <Form {...form}>
      <ComboboxField<WelcomeFlowForm>
        allowClear
        className="w-56"
        clearLabel={t("messages.none")}
        description={t("fields.tiktok.welcomeFlowDescription")}
        descriptionType="tooltip"
        disabled={isPending}
        emptyText={t("actions.noRecordFound")}
        emptyValue={null}
        hideMessage
        name="welcomeFlowId"
        options={flowOptions}
        placeholder={t("messages.none")}
        triggerValueChange={(value) =>
          execute({ welcomeFlowId: value || null })
        }
      />
    </Form>
  )
}
