"use client"

import {
  SEEDANCE_VENDOR_LABELS,
  SEEDANCE_VENDORS,
} from "@chatbotx.io/utils/video-models"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { AiIntegrationApiKeyDialog } from "@/features/integration-ai/components/ai-integration-api-key-dialog"
import { optionChipClass } from "@/features/social-posts/lib/segment-styles"
import { useWorkspaceId } from "@/hooks/routing"
import { connectSeedanceAction } from "./actions/connect.action"
import { connectSeedanceSchema } from "./schema/request"

export const SeedanceConnectDialog = () => {
  const [open, setOpen] = useState(false)
  const workspaceId = useWorkspaceId()
  const t = useTranslations()
  const router = useRouter()

  const { form, handleSubmitWithAction } = useHookFormAction(
    connectSeedanceAction.bind(null, workspaceId),
    zodResolver(connectSeedanceSchema),
    {
      actionProps: {
        onSuccess: () => {
          toast.success(
            t("messages.connectedSuccess", { feature: t("seedance.title") }),
          )
          setOpen(false)
          router.refresh()
        },
        onError: ({ error }) => {
          if (error.serverError) {
            toast.error(error.serverError)
          }
        },
      },
      formProps: {
        mode: "onChange",
        defaultValues: { apiKey: "" },
      },
    },
  )

  const vendor = form.watch("vendor")

  return (
    <AiIntegrationApiKeyDialog
      description={t("seedance.connect.description")}
      form={form}
      onOpenChange={setOpen}
      onSubmit={handleSubmitWithAction}
      open={open}
      title={t("seedance.title")}
    >
      <fieldset className="space-y-2">
        <legend className="mb-2 font-medium text-sm">
          {t("seedance.connect.vendorLabel")}
        </legend>
        <div className="flex flex-wrap gap-2">
          {SEEDANCE_VENDORS.map((item) => (
            <button
              aria-pressed={item === vendor}
              className={optionChipClass(item === vendor)}
              key={item}
              onClick={() =>
                form.setValue("vendor", item, { shouldValidate: true })
              }
              type="button"
            >
              {SEEDANCE_VENDOR_LABELS[item]}
            </button>
          ))}
        </div>
        <p className="text-muted-foreground text-xs">
          {t("seedance.connect.vendorHint")}
        </p>
      </fieldset>
    </AiIntegrationApiKeyDialog>
  )
}
