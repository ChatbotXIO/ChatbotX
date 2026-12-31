"use client"

import {
  type CredentialNotice,
  type ZaloCredentialPublic,
  type ZaloCredentialUpdate,
  zaloCredentialUpdateSchema,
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
import { cn } from "@chatbotx.io/ui/lib/utils"
import { zodResolver } from "@hookform/resolvers/zod"
import { SiZalo, SiZaloHex } from "@icons-pack/react-simple-icons"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ClockIcon,
  CopyIcon,
  Loader2Icon,
} from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { useClipboard } from "@/hooks/use-clipboard"
import { CredentialFallbackNote } from "../credential-fallback-note"
import { DeleteCredentialDialog } from "../delete-credential-dialog"
import { useCredentialScope } from "../provider/credential-scope-context"
import { SecretField } from "../secret-field"
import { deleteZaloSettingsAction } from "./delete-zalo-settings.action"
import { updateZaloSettingsAction } from "./update-zalo-settings.action"

export function ZaloSettings({
  publicConfig,
  isVerified,
  notice,
  isInherited = false,
  callbackOrigin,
  webhookUrl,
}: {
  publicConfig: ZaloCredentialPublic | null
  /** A real Zalo event has matched the stored OA Secret Key. */
  isVerified: boolean
  /** From `resolveCredentialNotice`: a key saved by the old form must be entered again. */
  notice: CredentialNotice | null
  isInherited?: boolean
  /** Origin to register with Zalo. See `MessengerSettings`' equivalent prop. */
  callbackOrigin: string
  webhookUrl: string
}) {
  const t = useTranslations()
  const { handleCopy } = useClipboard()
  const authCallbackUrl = `${callbackOrigin}/integrations/zalo/callback`

  return (
    <Card>
      <CardHeader className="items-center justify-center">
        <CardTitle className="flex items-center gap-2">
          <SiZalo className="size-6" fill={SiZaloHex} />
          <span>Zalo</span>
        </CardTitle>
        <CardAction>
          <EditZaloSettingsDialog publicConfig={publicConfig} />
        </CardAction>
      </CardHeader>
      <CardContent>
        {publicConfig?.clientId ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col">
              <div className="font-bold">{t("fields.appId.label")}:</div>
              <div className="flex items-center gap-2">
                <span className="truncate">{publicConfig.clientId}</span>
                <Button
                  className="flex-none"
                  onClick={() => handleCopy(publicConfig.clientId)}
                  size="icon"
                  type="button"
                  variant="outline"
                >
                  <CopyIcon className="size-4" />
                </Button>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <div className="font-bold">
                {t("fields.authCallbackUrl.label")}:
              </div>
              <div className="flex items-center gap-2">
                <span className="truncate">{authCallbackUrl}</span>
                <Button
                  className="flex-none"
                  onClick={() => handleCopy(authCallbackUrl)}
                  size="icon"
                  type="button"
                  variant="outline"
                >
                  <CopyIcon className="size-4" />
                </Button>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <div className="font-bold">{t("fields.webhookUrl.label")}:</div>
              <div className="flex items-center gap-2">
                <span className="truncate">{webhookUrl}</span>
                <Button
                  className="flex-none"
                  onClick={() => handleCopy(webhookUrl)}
                  size="icon"
                  type="button"
                  variant="outline"
                >
                  <CopyIcon className="size-4" />
                </Button>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <div className="font-bold">{t("fields.oaSecretKey.label")}:</div>
              <OaSecretKeyStatus
                status={oaSecretKeyStatus({ publicConfig, isVerified, notice })}
              />
            </div>
          </div>
        ) : (
          <CredentialFallbackNote isInherited={isInherited} />
        )}
      </CardContent>
    </Card>
  )
}

const OA_SECRET_KEY_STATUS = {
  missing: {
    Icon: AlertTriangleIcon,
    className: "text-amber-700 dark:text-amber-400",
  },
  reenter: {
    Icon: AlertTriangleIcon,
    className: "text-amber-700 dark:text-amber-400",
  },
  pending: { Icon: ClockIcon, className: "text-muted-foreground" },
  verified: {
    Icon: CheckCircle2Icon,
    className: "text-emerald-700 dark:text-emerald-400",
  },
} as const

function oaSecretKeyStatus({
  publicConfig,
  isVerified,
  notice,
}: {
  publicConfig: ZaloCredentialPublic
  isVerified: boolean
  notice: CredentialNotice | null
}): keyof typeof OA_SECRET_KEY_STATUS {
  if (notice === "reenterWebhookSecret") {
    return "reenter"
  }
  if (!publicConfig.hasVerifyToken) {
    return "missing"
  }
  return isVerified ? "verified" : "pending"
}

function OaSecretKeyStatus({
  status,
}: {
  status: keyof typeof OA_SECRET_KEY_STATUS
}) {
  const t = useTranslations()
  const { Icon, className } = OA_SECRET_KEY_STATUS[status]

  return (
    <p className="flex items-start gap-2 text-sm">
      <Icon className={cn("mt-0.5 size-4 flex-none", className)} />
      {t(`fields.oaSecretKey.${status}`)}
    </p>
  )
}

export function EditZaloSettingsDialog({
  publicConfig,
}: {
  publicConfig: ZaloCredentialPublic | null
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
          {t("messages.editFeature", { feature: "Zalo" })}
        </DialogTitle>

        <EditZaloSettingsForm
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

export function EditZaloSettingsForm({
  publicConfig,
  onClose,
}: {
  publicConfig: ZaloCredentialPublic | null
  onClose?: () => void
}) {
  const t = useTranslations()
  const scope = useCredentialScope()

  const { form, handleSubmitWithAction, resetFormAndAction } =
    useHookFormAction(
      updateZaloSettingsAction.bind(null, scope),
      zodResolver(zaloCredentialUpdateSchema),
      {
        actionProps: {
          onSuccess: () => {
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
          defaultValues: {
            clientId: publicConfig?.clientId ?? "",
            version: publicConfig?.version ?? "v2.0",
            verifyToken: "",
            clientSecret: "",
          } satisfies ZaloCredentialUpdate,
        },
      },
    )

  const { execute: executeDelete, isPending: isDeleting } = useAction(
    deleteZaloSettingsAction.bind(null, scope),
    {
      onSuccess: () => {
        toast.success(t("messages.deletedSuccess", { feature: "Zalo" }))
        onClose?.()
      },
      onError: ({ error }) =>
        error.serverError && toast.error(error.serverError),
    },
  )

  return (
    <Form {...form}>
      <form className="flex flex-col gap-4" onSubmit={handleSubmitWithAction}>
        <InputField label={t("fields.appId.label")} name="clientId" required />

        <SecretField
          isSet={publicConfig !== null}
          label={t("fields.appSecret.label")}
          name="clientSecret"
        />

        <SecretField
          description={t("fields.oaSecretKey.hint")}
          isSet={publicConfig?.hasVerifyToken === true}
          label={t("fields.oaSecretKey.label")}
          name="verifyToken"
          required={false}
        />

        <InputField
          label={t("fields.apiVersion.label")}
          name="version"
          required
        />

        <div className="flex items-center justify-between gap-2">
          {publicConfig !== null && (
            <DeleteCredentialDialog
              disabled={form.formState.isSubmitting}
              feature="Zalo"
              isDeleting={isDeleting}
              onConfirm={() => executeDelete()}
            />
          )}
          <div className="ms-auto flex gap-2">
            <Button
              onClick={() => {
                resetFormAndAction()
                onClose?.()
              }}
              type="button"
              variant="outline"
            >
              {t("actions.cancel")}
            </Button>
            <Button
              disabled={
                !form.formState.isValid ||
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
