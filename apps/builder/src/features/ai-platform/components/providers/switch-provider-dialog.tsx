"use client"

import { aiProviderLabels } from "@chatbotx.io/ai/models"
import type { PlatformAiProvider } from "@chatbotx.io/database/partials"
import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { AlertTriangleIcon, Loader2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { setAiPlatformActiveProviderAction } from "../../actions/set-active-provider.action"
import type { AiPlatformScopeKind } from "../../schema/action"
import { providerActionButtonProps } from "./provider-action-button"

/**
 * Makes `provider` the running one after a confirmation that names the
 * provider it replaces and warns, in general terms, that AI files embedded
 * with the old provider need processing again (at the customers' credits).
 */
export function SwitchProviderDialog({
  scopeKind,
  provider,
  runningProvider,
}: {
  scopeKind: AiPlatformScopeKind
  provider: PlatformAiProvider
  runningProvider: PlatformAiProvider | undefined
}) {
  const t = useTranslations()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const label = aiProviderLabels[provider]

  const { execute, isPending } = useAction(
    setAiPlatformActiveProviderAction.bind(null, scopeKind),
    {
      onSuccess: () => {
        setOpen(false)
        toast.success(t("aiPlatform.provider.activated", { provider: label }))
        router.refresh()
      },
      onError: ({ error }) => {
        toast.error(error.serverError ?? t("aiPlatform.errors.generic"))
      },
    },
  )

  return (
    <AlertDialog onOpenChange={setOpen} open={open}>
      <AlertDialogTrigger
        render={
          <Button {...providerActionButtonProps} type="button">
            {t("aiPlatform.provider.setActive")}
          </Button>
        }
      />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("aiPlatform.switchDialog.title", { provider: label })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {runningProvider
              ? t("aiPlatform.switchDialog.description", {
                  from: aiProviderLabels[runningProvider],
                  to: label,
                })
              : t("aiPlatform.switchDialog.descriptionFirst", {
                  provider: label,
                })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {runningProvider && (
          <Alert variant="warning">
            <AlertTriangleIcon />
            <AlertDescription>
              {t("aiPlatform.switchDialog.filesWarning")}
            </AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>
            {t("actions.cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            disabled={isPending}
            onClick={(event) => {
              event.preventDefault()
              execute({ provider })
            }}
          >
            {isPending && <Loader2Icon className="me-2 size-4 animate-spin" />}
            {t("aiPlatform.switchDialog.confirm", { provider: label })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
