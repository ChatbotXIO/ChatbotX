"use client"

import {
  type LeadConnectorCredentialPublic,
  type LeadConnectorCredentialUpdate,
  leadConnectorCredentialUpdateSchema,
} from "@chatbotx.io/database/partials"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { CopyIcon, Loader2Icon, PlugIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { useClipboard } from "@/hooks/use-clipboard"
import { CredentialFallbackNote } from "../credential-fallback-note"
import { DeleteCredentialDialog } from "../delete-credential-dialog"
import { useCredentialScope } from "../provider/credential-scope-context"
import { deleteLeadConnectorSettingsAction } from "./delete-lead-connector-settings.action"
import { updateLeadConnectorSettingsAction } from "./update-lead-connector-settings.action"

const TITLE = "LeadConnector"

export function LeadConnectorSettings({
  publicConfig,
  isInherited = false,
  returnUrl,
  scopes,
}: {
  publicConfig: LeadConnectorCredentialPublic | null
  isInherited?: boolean
  /** Redirect URL to register on the app. */
  returnUrl: string
  /** Scopes to enable on the app. */
  scopes: readonly string[]
}) {
  const t = useTranslations()
  const { handleCopy } = useClipboard()
  const scopesLabel = t("fields.tokenScopes.label")

  return (
    <Card>
      <CardHeader className="items-center justify-center">
        <CardTitle className="flex items-center gap-2">
          <PlugIcon className="size-6" />
          <span>{TITLE}</span>
        </CardTitle>
        <CardAction>
          <EditLeadConnectorSettingsDialog publicConfig={publicConfig} />
        </CardAction>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-4">
          {publicConfig?.clientId ? (
            <CopyRow
              label={t("fields.clientId.label")}
              onCopy={handleCopy}
              value={publicConfig.clientId}
            />
          ) : (
            <CredentialFallbackNote isInherited={isInherited} />
          )}
          {/* Shown while unset too: both are needed to create the app. */}
          <div className="flex flex-col gap-2">
            <CopyRow
              label={t("fields.authCallbackUrl.label")}
              onCopy={handleCopy}
              value={returnUrl}
            />
            <p className="text-muted-foreground text-sm">
              {t("fields.authCallbackUrl.hint")}
            </p>
          </div>
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <div className="font-bold">{scopesLabel}:</div>
              <Button
                aria-label={t("actions.copyNamed", { name: scopesLabel })}
                className="flex-none"
                // Space-separated, as in an OAuth `scope` parameter.
                onClick={() => handleCopy(scopes.join(" "))}
                size="icon"
                type="button"
                variant="outline"
              >
                <CopyIcon className="size-4" />
              </Button>
            </div>
            <ul className="flex flex-wrap gap-1" dir="ltr">
              {scopes.map((scope) => (
                <li
                  className="rounded-md border bg-muted/40 px-2 py-0.5 font-mono text-xs"
                  key={scope}
                >
                  {scope}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

function CopyRow(props: {
  label: string
  value: string
  onCopy: (value: string) => void
}) {
  const t = useTranslations()

  return (
    <div className="flex flex-col gap-2">
      <div className="font-bold">{props.label}:</div>
      <div className="flex items-center gap-2">
        <span className="truncate">{props.value}</span>
        <Button
          aria-label={t("actions.copyNamed", { name: props.label })}
          className="flex-none"
          onClick={() => props.onCopy(props.value)}
          size="icon"
          type="button"
          variant="outline"
        >
          <CopyIcon className="size-4" />
        </Button>
      </div>
    </div>
  )
}

function EditLeadConnectorSettingsDialog({
  publicConfig,
}: {
  publicConfig: LeadConnectorCredentialPublic | null
}) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const router = useRouter()

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger
        render={
          <Button size="sm" type="button">
            {t("actions.edit")}
          </Button>
        }
      />
      <DialogContent>
        <DialogTitle>
          {t("messages.editFeature", { feature: TITLE })}
        </DialogTitle>
        <EditLeadConnectorSettingsForm
          onClose={() => {
            setOpen(false)
            router.refresh()
          }}
          publicConfig={publicConfig}
        />
      </DialogContent>
    </Dialog>
  )
}

function EditLeadConnectorSettingsForm({
  publicConfig,
  onClose,
}: {
  publicConfig: LeadConnectorCredentialPublic | null
  onClose: () => void
}) {
  const t = useTranslations()
  const scope = useCredentialScope()
  const { form, handleSubmitWithAction, resetFormAndAction } =
    useHookFormAction(
      updateLeadConnectorSettingsAction.bind(null, scope),
      zodResolver(leadConnectorCredentialUpdateSchema),
      {
        actionProps: {
          onSuccess: () => onClose(),
          onError: ({ error }) => {
            if (error.serverError) {
              toast.error(error.serverError)
            }
          },
        },
        formProps: {
          mode: "onChange",
          defaultValues: {
            clientId: publicConfig?.clientId ?? "",
            clientSecret: "",
          } satisfies LeadConnectorCredentialUpdate,
        },
      },
    )

  const { execute: executeDelete, isPending: isDeleting } = useAction(
    deleteLeadConnectorSettingsAction.bind(null, scope),
    {
      onSuccess: () => {
        toast.success(t("messages.deletedSuccess", { feature: TITLE }))
        onClose()
      },
      onError: ({ error }) =>
        error.serverError && toast.error(error.serverError),
    },
  )
  // A saved public config means its secret is stored (it is never sent to the
  // client), but only for that client id: another one needs its own secret.
  const hasStoredSecret =
    publicConfig !== null &&
    form.watch("clientId").trim() === publicConfig.clientId
  const hasMissingSecret = !(
    hasStoredSecret || form.watch("clientSecret")?.trim()
  )

  return (
    <Form {...form}>
      <form className="flex flex-col gap-4" onSubmit={handleSubmitWithAction}>
        <InputField
          label={t("fields.clientId.label")}
          name="clientId"
          required
        />
        <div className="flex flex-col gap-2">
          <InputField
            description={
              hasStoredSecret ? t("fields.clientSecret.keepHint") : undefined
            }
            label={t("fields.clientSecret.label")}
            name="clientSecret"
            required={!hasStoredSecret}
            type="password"
          />
          <span className="text-muted-foreground text-sm">
            {hasStoredSecret
              ? t("fields.clientSecret.isSet")
              : t("fields.clientSecret.isNotSet")}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          {publicConfig !== null && (
            <DeleteCredentialDialog
              disabled={form.formState.isSubmitting}
              feature={TITLE}
              isDeleting={isDeleting}
              onConfirm={() => executeDelete()}
            />
          )}
          <div className="ms-auto flex gap-2">
            <Button
              onClick={() => {
                resetFormAndAction()
                onClose()
              }}
              type="button"
              variant="outline"
            >
              {t("actions.cancel")}
            </Button>
            <Button
              disabled={
                !form.formState.isValid ||
                hasMissingSecret ||
                form.formState.isSubmitting ||
                isDeleting
              }
              type="submit"
            >
              {form.formState.isSubmitting && (
                <Loader2Icon className="size-4 animate-spin" />
              )}
              {t("actions.save")}
            </Button>
          </div>
        </div>
      </form>
    </Form>
  )
}
