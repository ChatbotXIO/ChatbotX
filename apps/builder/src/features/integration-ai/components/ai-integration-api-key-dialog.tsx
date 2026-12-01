"use client"

import { InputField } from "@chatbotx.io/ui/components/form/input-field"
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
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { FormEvent } from "react"
import type { FieldValues, Path, UseFormReturn } from "react-hook-form"
import type { AiProviderPathParam } from "@/features/integrations/schema/ai-provider"
import { AiCredentialSourceFields } from "./ai-credential-source-fields"

type AiIntegrationApiKeyDialogProps<TForm extends FieldValues> = {
  /**
   * The AI provider whose platform key the "use the platform key" choice
   * refers to. Omitted for non-AI API-key integrations (Mailchimp, Klaviyo…),
   * which only ever take their own key.
   */
  provider?: AiProviderPathParam
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  credentialLabel?: string
  form: UseFormReturn<TForm>
  onSubmit: (event: FormEvent<HTMLFormElement>) => void | Promise<void>
}

/**
 * Shared "connect via API key" dialog for AI provider integrations: an own
 * API key, or the platform key with the data-notice confirmation when the
 * platform key is available. The owning feature wires up the provider-specific
 * action via `useHookFormAction` and passes the resulting `form` + submit
 * handler in.
 */
export function AiIntegrationApiKeyDialog<TForm extends FieldValues>({
  provider,
  open,
  onOpenChange,
  title,
  description,
  credentialLabel,
  form,
  onSubmit,
}: AiIntegrationApiKeyDialogProps<TForm>) {
  const t = useTranslations()

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogTrigger
        render={
          <Button size="sm" variant="secondary">
            {t("actions.connect")}
          </Button>
        }
      />
      <DialogContent className="max-h-screen overflow-y-scroll sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t("actions.connectFeature", { feature: title })}
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form className="flex-1 space-y-4" onSubmit={onSubmit}>
            {provider ? (
              <AiCredentialSourceFields<TForm>
                credentialLabel={credentialLabel}
                provider={provider}
              />
            ) : (
              <InputField
                label={credentialLabel ?? t("fields.apiKey.label")}
                name={"apiKey" as Path<TForm>}
                required
              />
            )}
            <DialogFooter>
              <DialogClose
                render={
                  <Button type="button" variant="secondary">
                    {t("actions.cancel")}
                  </Button>
                }
              />
              <Button
                disabled={
                  !form.formState.isValid || form.formState.isSubmitting
                }
                type="submit"
              >
                {form.formState.isSubmitting && (
                  <Loader2Icon className="animate-spin" />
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
