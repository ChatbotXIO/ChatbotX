"use client"

import type { AiPlatformProviderConfig } from "@chatbotx.io/business/ai-platform"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { Loader2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { saveAiPlatformCredentialAction } from "../../actions/save-credential.action"
import {
  type AiPlatformScopeKind,
  type SaveAiPlatformCredentialInput,
  saveAiPlatformCredentialSchema,
} from "../../schema/action"

import { providerActionButtonProps } from "./provider-action-button"

/** Saves (or replaces) a provider's API key; the saved key is never shown. */
export function ApiKeyDialog({
  scopeKind,
  provider,
  label,
  hasKey,
  variant = "default",
}: {
  scopeKind: AiPlatformScopeKind
  provider: AiPlatformProviderConfig["provider"]
  label: string
  hasKey: boolean
  variant?: "default" | "outline"
}) {
  const t = useTranslations()
  const router = useRouter()
  const [open, setOpen] = useState(false)

  const { form, handleSubmitWithAction, resetFormAndAction } =
    useHookFormAction(
      saveAiPlatformCredentialAction.bind(null, scopeKind),
      zodResolver(saveAiPlatformCredentialSchema),
      {
        actionProps: {
          onSuccess: () => {
            toast.success(t("messages.savedSuccessfully"))
            resetFormAndAction()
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
          defaultValues: {
            provider,
            apiKey: "",
          } satisfies SaveAiPlatformCredentialInput,
        },
      },
    )

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger
        render={
          <Button
            {...(hasKey
              ? providerActionButtonProps
              : { size: "sm" as const, variant })}
            type="button"
          >
            {hasKey
              ? t("aiPlatform.provider.replaceKey")
              : t("aiPlatform.provider.setKey")}
          </Button>
        }
      />
      <DialogContent>
        <DialogTitle>
          {t("aiPlatform.provider.keyDialogTitle", { provider: label })}
        </DialogTitle>
        <Form {...form}>
          <form
            className="flex flex-col gap-4"
            onSubmit={handleSubmitWithAction}
          >
            <InputField
              autoComplete="off"
              description={t("aiPlatform.provider.keyHidden")}
              label={t("fields.apiKey.label")}
              name="apiKey"
              required
              type="password"
            />
            <div className="flex justify-end gap-2">
              <Button
                onClick={() => {
                  resetFormAndAction()
                  setOpen(false)
                }}
                type="button"
                variant="outline"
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
                  <Loader2Icon className="size-4 animate-spin" />
                )}
                {t("actions.save")}
              </Button>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
