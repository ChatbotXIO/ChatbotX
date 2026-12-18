"use client"

import {
  type TiktokAdsCredentialPublic,
  type TiktokAdsCredentialUpdate,
  tiktokAdsCredentialUpdateSchema,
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
import { SiTiktok, SiTiktokHex } from "@icons-pack/react-simple-icons"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { CopyIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { useClipboard } from "@/hooks/use-clipboard"
import { CredentialFallbackNote } from "../credential-fallback-note"
import { DeleteCredentialDialog } from "../delete-credential-dialog"
import { useCredentialScope } from "../provider/credential-scope-context"
import { deleteTiktokAdsSettingsAction } from "./delete-tiktok-ads-settings.action"
import { updateTiktokAdsSettingsAction } from "./update-tiktok-ads-settings.action"

export function TiktokAdsSettings({
  publicConfig,
  isInherited = false,
  callbackOrigin,
}: {
  publicConfig: TiktokAdsCredentialPublic | null
  isInherited?: boolean
  /** Origin to register as the app's redirect URL. See `MessengerSettings`' equivalent prop. */
  callbackOrigin: string
}) {
  const t = useTranslations()
  const { handleCopy } = useClipboard()
  const redirectUrl = `${callbackOrigin}/integrations/tiktok-ads/callback`

  return (
    <Card>
      <CardHeader className="items-center justify-center">
        <CardTitle className="flex items-center gap-2">
          <SiTiktok className="size-6 dark:fill-zinc-100" fill={SiTiktokHex} />
          <span>{t("fields.tiktokAds.label")}</span>
        </CardTitle>
        <CardAction>
          <EditDialog publicConfig={publicConfig} />
        </CardAction>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-4">
          {publicConfig?.appId ? (
            <>
              <Row
                label={t("fields.tiktokAds.appId")}
                onCopy={handleCopy}
                value={publicConfig.appId}
              />
              <Row
                label={t("fields.tiktokAds.authorizationUrl")}
                onCopy={handleCopy}
                value={publicConfig.authorizationUrl}
              />
            </>
          ) : (
            <CredentialFallbackNote isInherited={isInherited} />
          )}
          {/* Shown while unset too: it is registered on the TikTok app before the app exists here. */}
          <div className="flex flex-col gap-2">
            <Row
              label={t("fields.tiktokAds.redirectUrl")}
              onCopy={handleCopy}
              value={redirectUrl}
            />
            <p className="text-muted-foreground text-sm">
              {t("fields.tiktokAds.redirectUrlHint")}
            </p>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

function Row(props: {
  label: string
  value: string
  onCopy: (value: string) => void
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="font-bold">{props.label}:</div>
      <div className="flex items-center gap-2">
        <span className="truncate">{props.value}</span>
        <Button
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

function EditDialog({
  publicConfig,
}: {
  publicConfig: TiktokAdsCredentialPublic | null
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
          {t("messages.editFeature", { feature: t("fields.tiktokAds.label") })}
        </DialogTitle>
        <EditForm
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

function EditForm({
  publicConfig,
  onClose,
}: {
  publicConfig: TiktokAdsCredentialPublic | null
  onClose?: () => void
}) {
  const t = useTranslations()
  const scope = useCredentialScope()
  // The secret is required by the stored credential, so a saved public config
  // means it is set (it is never sent to the client).
  const hasStoredSecret = publicConfig !== null
  const { form, handleSubmitWithAction } = useHookFormAction(
    updateTiktokAdsSettingsAction.bind(null, scope),
    zodResolver(tiktokAdsCredentialUpdateSchema),
    {
      actionProps: {
        onError: ({ error }) => {
          if (error.serverError) {
            toast.error(error.serverError)
          }
        },
        onSuccess: () => onClose?.(),
      },
      formProps: {
        defaultValues: {
          appId: publicConfig?.appId ?? "",
          secret: "",
          authorizationUrl: publicConfig?.authorizationUrl ?? "",
        } satisfies TiktokAdsCredentialUpdate,
        mode: "onChange",
      },
    },
  )
  const { execute: executeDelete, isPending: isDeleting } = useAction(
    deleteTiktokAdsSettingsAction.bind(null, scope),
    {
      onError: ({ error }) =>
        error.serverError && toast.error(error.serverError),
      onSuccess: () => {
        toast.success(
          t("messages.deletedSuccess", {
            feature: t("fields.tiktokAds.label"),
          }),
        )
        onClose?.()
      },
    },
  )
  const hasMissingSecret = !(hasStoredSecret || form.watch("secret")?.trim())

  return (
    <Form {...form}>
      <form className="flex flex-col gap-4" onSubmit={handleSubmitWithAction}>
        <InputField label={t("fields.tiktokAds.appId")} name="appId" required />
        <div className="flex flex-col gap-2">
          <InputField
            description={t("fields.tiktokAds.secretKeepHint")}
            label={t("fields.tiktokAds.secret")}
            name="secret"
            required
            type="password"
          />
          <span className="text-muted-foreground text-sm">
            {hasStoredSecret
              ? t("fields.tiktokAds.secretIsSet")
              : t("fields.tiktokAds.secretIsNotSet")}
          </span>
        </div>
        <InputField
          description={t("fields.tiktokAds.authorizationUrlHint")}
          label={t("fields.tiktokAds.authorizationUrl")}
          name="authorizationUrl"
          required
        />
        <div className="flex justify-between gap-2">
          {publicConfig !== null && (
            <DeleteCredentialDialog
              feature={t("fields.tiktokAds.label")}
              isDeleting={isDeleting}
              onConfirm={() => executeDelete()}
            />
          )}
          <Button
            className="ms-auto"
            disabled={
              !form.formState.isValid ||
              hasMissingSecret ||
              form.formState.isSubmitting
            }
            type="submit"
          >
            {t("actions.save")}
          </Button>
        </div>
      </form>
    </Form>
  )
}
