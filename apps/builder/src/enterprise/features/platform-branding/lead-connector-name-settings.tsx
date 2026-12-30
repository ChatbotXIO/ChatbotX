"use client"

import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { Loader2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { updateLeadConnectorNameSchema } from "./schema"
import { updateLeadConnectorNameAction } from "./update-lead-connector-name.action"

export function LeadConnectorNameSettings({
  name,
  defaultName,
}: {
  name: string
  defaultName: string
}) {
  const t = useTranslations()
  const router = useRouter()
  const title = t("platformLeadConnectorName.title", { defaultName })

  const { form, handleSubmitWithAction } = useHookFormAction(
    updateLeadConnectorNameAction,
    zodResolver(updateLeadConnectorNameSchema),
    {
      actionProps: {
        onSuccess: () => {
          toast.success(t("messages.updatedSuccess", { feature: title }))
          router.refresh()
        },
        onError: ({ error }) => {
          if (error.serverError) {
            toast.error(error.serverError)
          }
        },
      },
      formProps: {
        defaultValues: { leadConnectorName: name },
      },
    },
  )

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>
          {t("platformLeadConnectorName.description", { defaultName })}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form className="space-y-4" onSubmit={handleSubmitWithAction}>
            <InputField
              label={t("fields.name.label")}
              name="leadConnectorName"
              placeholder={defaultName}
            />
            <div className="flex justify-end">
              <Button disabled={form.formState.isSubmitting} type="submit">
                {form.formState.isSubmitting && (
                  <Loader2Icon className="size-4 animate-spin" />
                )}
                {t("actions.save")}
              </Button>
            </div>
          </form>
        </Form>
      </CardContent>
    </Card>
  )
}
