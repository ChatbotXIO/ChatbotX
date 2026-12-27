"use client"

import { aiProviderLabels } from "@chatbotx.io/ai/models"
import type { PlatformAiProvider } from "@chatbotx.io/database/partials"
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
import { Loader2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { deactivateAiPlatformProviderAction } from "../../actions/deactivate-provider.action"
import type { AiPlatformScopeKind } from "../../schema/action"
import { providerActionButtonProps } from "./provider-action-button"

export function DeactivateProviderDialog({
  scopeKind,
  provider,
  expectedVersion,
}: {
  scopeKind: AiPlatformScopeKind
  provider: PlatformAiProvider
  expectedVersion: string
}) {
  const t = useTranslations()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const label = aiProviderLabels[provider]
  const { execute, isPending } = useAction(
    deactivateAiPlatformProviderAction.bind(null, scopeKind),
    {
      onSuccess: () => {
        setOpen(false)
        toast.success(t("messages.updatedSuccess", { feature: label }))
        router.refresh()
      },
      onError: ({ error }) => {
        toast.error(error.serverError ?? t("aiPlatform.errors.generic"))
      },
    },
  )
  return (
    <AlertDialog
      onOpenChange={(nextOpen) => {
        if (!isPending) {
          setOpen(nextOpen)
        }
      }}
      open={open}
    >
      <AlertDialogTrigger
        render={
          <Button
            {...providerActionButtonProps}
            type="button"
            variant="outline"
          >
            {t("actions.deactivate")}
          </Button>
        }
      />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("aiPlatform.deactivateDialog.title", { provider: label })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("aiPlatform.deactivateDialog.description")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>
            {t("actions.cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            disabled={isPending}
            onClick={(event) => {
              event.preventDefault()
              if (!isPending) {
                execute({ provider, expectedVersion })
              }
            }}
          >
            {isPending && <Loader2Icon className="me-2 size-4 animate-spin" />}
            {t("actions.deactivate")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
