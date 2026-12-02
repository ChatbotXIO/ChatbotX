"use client"

import { InputNumberField } from "@chatbotx.io/ui/components/form/input-number-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@chatbotx.io/ui/components/ui/collapsible"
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
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { useQueryClient } from "@tanstack/react-query"
import { ChevronsUpDown } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { AiCredentialSourceFields } from "@/features/integration-ai/components/ai-credential-source-fields"
import { orpc } from "@/lib/orpc/query"
import { connectOpenAIAction } from "./actions/connect.action"
import { connectOpenAISchema } from "./schema/request"

export const OpenAIConnectDialog = ({
  workspaceId,
}: {
  workspaceId: string
}) => {
  const [open, setOpen] = useState(false)
  const [isOpenOptions, setIsOpenOptions] = useState<boolean>(false)

  const t = useTranslations()
  const router = useRouter()
  const queryClient = useQueryClient()

  const { form, handleSubmitWithAction } = useHookFormAction(
    connectOpenAIAction.bind(null, workspaceId),
    zodResolver(connectOpenAISchema),
    {
      actionProps: {
        onSuccess: () => {
          setOpen(false)
          queryClient.invalidateQueries({
            queryKey: orpc.integrationAiAPI.listAiPlatformProviders.key(),
          })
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
        defaultValues: {
          credentialSource: "own",
          apiKey: "",
          temperature: 1.0,
          maxOutputTokens: 200,
        },
      },
    },
  )

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger
        render={
          <Button size="sm" variant="secondary">
            {t("actions.connect")}
          </Button>
        }
      />
      <DialogContent className={"max-h-screen max-w-xl overflow-y-scroll"}>
        <DialogHeader>
          <DialogTitle>
            {t("actions.connectFeature", {
              feature: t("fields.openai.label"),
            })}
          </DialogTitle>
          <DialogDescription />
        </DialogHeader>
        <Form {...form}>
          <form className="flex-1 space-y-4" onSubmit={handleSubmitWithAction}>
            <AiCredentialSourceFields provider="openai" />

            <Collapsible onOpenChange={setIsOpenOptions} open={isOpenOptions}>
              <div className="flex items-center justify-between space-x-4">
                <CollapsibleTrigger
                  nativeButton={false}
                  render={
                    <div className="flex w-full items-center">
                      <div className="flex-1 font-semibold text-sm">
                        {t("actions.moreOptions")}
                      </div>
                      <Button className="w-9 p-0" size="sm" variant="ghost">
                        <ChevronsUpDown className="h-4 w-4" />
                        <span className="sr-only">{t("actions.toggle")}</span>
                      </Button>
                    </div>
                  }
                />
              </div>
              <CollapsibleContent className="space-y-2">
                <InputNumberField
                  label={t("fields.temperature.label")}
                  max={2}
                  min={0}
                  name="temperature"
                  stepper={0.1}
                />

                <InputNumberField
                  label={t("fields.maxOutputTokens.label")}
                  max={8192}
                  min={1}
                  name="maxOutputTokens"
                  stepper={1}
                />
              </CollapsibleContent>
            </Collapsible>

            <DialogFooter>
              <DialogClose
                render={
                  <Button type="button" variant="secondary">
                    {t("actions.cancel")}
                  </Button>
                }
              />

              <Button type="submit">{t("actions.confirm")}</Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
