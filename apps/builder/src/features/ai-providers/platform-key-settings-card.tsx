"use client"

import {
  type AiPlatformCredentialKind,
  type AiPlatformCredentialProvider,
  hasRequiredPlatformAiCapability,
  type PlatformAiPolicyRow,
  requiredPlatformAiCapabilityFor,
} from "@chatbotx.io/database/partials"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { SwitchField } from "@chatbotx.io/ui/components/form/switch-field"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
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
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { InfoIcon, Loader2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { type ReactNode, useEffect, useState } from "react"
import { useFormContext, useWatch } from "react-hook-form"
import type { CredentialScope } from "@/features/platform-credentials/scope"
import { DeleteCredentialDialog } from "../platform-credentials/delete-credential-dialog"
import { ModelPolicyFields } from "./model-policy-editor"
import type { AiPlatformSettingsForm } from "./schema"

/** Serializable admin view of one slot — never carries the key. */
export type PlatformKeySlotView = {
  configured: boolean
  enabled: boolean
  /** Enabled policy rows; a configured key with `0` serves no model. */
  modelCount: number
  /** The slot's current model policy (empty when not configured). */
  policy: PlatformAiPolicyRow[]
}

type PlatformKeySettingsCardProps = {
  title: string
  view: PlatformKeySlotView
  renderForm: (onClose: () => void) => ReactNode
}

export function PlatformKeySettingsCard({
  title,
  view,
  renderForm,
}: PlatformKeySettingsCardProps) {
  const t = useTranslations("platformAiProviders")
  const tRoot = useTranslations()
  const [open, setOpen] = useState(false)
  const router = useRouter()

  return (
    <Card>
      <CardHeader className="items-center justify-center">
        <CardTitle className="flex items-center gap-2">
          <span className="font-semibold text-lg">{title}</span>
          {view.configured && (
            <Badge variant={view.enabled ? "default" : "secondary"}>
              {view.enabled ? t("status.enabled") : t("status.disabled")}
            </Badge>
          )}
        </CardTitle>
        <CardAction>
          <Dialog onOpenChange={setOpen} open={open}>
            <DialogTrigger
              render={
                <Button size="sm" type="button">
                  {tRoot("actions.edit")}
                </Button>
              }
            />
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
              <DialogTitle>
                {tRoot("messages.editFeature", { feature: title })}
              </DialogTitle>
              {renderForm(() => {
                setOpen(false)
                router.refresh()
              })}
            </DialogContent>
          </Dialog>
        </CardAction>
      </CardHeader>
      <CardContent>
        {view.configured ? (
          <div className="flex flex-col gap-2 text-sm">
            <div>
              <span className="font-bold">{t("fields.apiKey")}: </span>
              <span>••••••••</span>
            </div>
            {view.modelCount === 0 ? (
              <p className="text-amber-700 dark:text-amber-500">
                {t("modelPolicy.noModelEnabled")}
              </p>
            ) : (
              <p className="text-muted-foreground">
                {t("modelPolicy.modelCount", { count: view.modelCount })}
              </p>
            )}
          </div>
        ) : (
          <p className="text-muted-foreground text-sm">
            {t("status.notConfigured")}
          </p>
        )}
      </CardContent>
    </Card>
  )
}

export const platformKeyFormDefaults = (
  view: PlatformKeySlotView,
): AiPlatformSettingsForm => ({
  apiKey: "",
  enabled: view.enabled,
  rows: view.policy,
})

/**
 * The shared field set: key, the models it serves, and the on/off switch. The
 * switch can only be on while the models include the capability the key's kind
 * needs (chat for an AI Agent key, router evaluation for an AI Router key);
 * the service enforces the same rule. Must render inside a `<Form>` provider.
 */
export function PlatformKeyFormFields({
  scope,
  view,
  kind,
  provider,
  title,
  onPolicyValidityChange,
}: {
  scope: CredentialScope
  view: PlatformKeySlotView
  kind: AiPlatformCredentialKind
  provider: AiPlatformCredentialProvider
  title: string
  onPolicyValidityChange: (valid: boolean) => void
}) {
  const t = useTranslations()
  const { setValue } = useFormContext<AiPlatformSettingsForm>()
  const rows = useWatch({ name: "rows" }) as PlatformAiPolicyRow[]
  const enabled = useWatch({ name: "enabled" }) as boolean
  const canEnable = hasRequiredPlatformAiCapability(kind, rows)
  const required = requiredPlatformAiCapabilityFor(kind)

  useEffect(() => {
    if (enabled && !canEnable) {
      setValue("enabled", false, { shouldDirty: true, shouldValidate: true })
    }
  }, [enabled, canEnable, setValue])

  return (
    <>
      <InputField
        autoComplete="off"
        description={
          view.configured ? t("messages.leaveEmptyToKeepSecret") : undefined
        }
        descriptionType="tooltip"
        label={t("platformAiProviders.fields.apiKey")}
        name="apiKey"
        required={!view.configured}
        type="password"
      />
      <SwitchField
        description={
          canEnable
            ? t(
                scope === "user"
                  ? "platformAiProviders.fields.ownerEnabledDescription"
                  : "platformAiProviders.fields.enabledDescription",
              )
            : t("platformAiProviders.modelPolicy.errors.requiredModel", {
                capability: required,
              })
        }
        descriptionType="tooltip"
        disabled={!canEnable}
        label={t("platformAiProviders.fields.enabled")}
        name="enabled"
      />
      <div className="space-y-2">
        <h4 className="flex items-center gap-1 font-semibold text-sm">
          {t("platformAiProviders.modelPolicy.title", { provider: title })}
          <Tooltip>
            <TooltipTrigger
              render={
                <InfoIcon className="size-3.5 cursor-help text-muted-foreground" />
              }
            />
            <TooltipContent className="max-w-sm space-y-1">
              <p>{t("platformAiProviders.modelPolicy.description")}</p>
              <p>{t("platformAiProviders.modelPolicy.perCallNotice")}</p>
              <p>{t("platformAiProviders.modelPolicy.propagationNotice")}</p>
            </TooltipContent>
          </Tooltip>
        </h4>
        <ModelPolicyFields
          onChange={(next, valid) => {
            setValue("rows", next, { shouldDirty: true, shouldValidate: true })
            // Saving with no model enabled would leave a key that serves nothing.
            onPolicyValidityChange(valid && next.length > 0)
          }}
          provider={provider}
          rows={view.policy}
        />
      </div>
    </>
  )
}

export function PlatformKeyFormFooter({
  title,
  configured,
  isValid,
  isSubmitting,
  isDeleting,
  onDelete,
  onCancel,
}: {
  title: string
  configured: boolean
  isValid: boolean
  isSubmitting: boolean
  isDeleting: boolean
  onDelete: () => void
  onCancel: () => void
}) {
  const t = useTranslations()
  return (
    <div className="flex items-center justify-between gap-2">
      {configured && (
        <DeleteCredentialDialog
          disabled={isSubmitting}
          feature={title}
          isDeleting={isDeleting}
          onConfirm={onDelete}
        />
      )}
      <div className="ms-auto flex gap-2">
        <Button onClick={onCancel} type="button" variant="outline">
          {t("actions.cancel")}
        </Button>
        <Button disabled={!isValid || isSubmitting || isDeleting} type="submit">
          {isSubmitting && <Loader2Icon className="size-4 animate-spin" />}
          {t("actions.save")}
        </Button>
      </div>
    </div>
  )
}
