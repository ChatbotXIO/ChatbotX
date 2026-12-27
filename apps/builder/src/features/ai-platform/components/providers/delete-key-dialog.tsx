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
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { toast } from "sonner"
import { DeleteCredentialDialog } from "@/features/platform-credentials/delete-credential-dialog"
import { removeAiPlatformCredentialAction } from "../../actions/remove-credential.action"
import type { AiPlatformScopeKind } from "../../schema/action"
import { providerActionButtonProps } from "./provider-action-button"

export function DeleteKeyDialog({
  scopeKind,
  provider,
  isActive,
  expectedVersion,
}: {
  scopeKind: AiPlatformScopeKind
  provider: PlatformAiProvider
  expectedVersion: string
  isActive: boolean
}) {
  const t = useTranslations()
  const router = useRouter()
  const label = aiProviderLabels[provider]

  const remove = useAction(
    removeAiPlatformCredentialAction.bind(null, scopeKind),
    {
      onSuccess: () => {
        toast.success(t("messages.deletedSuccess", { feature: label }))
        router.refresh()
      },
      onError: ({ error }) => {
        toast.error(error.serverError ?? t("aiPlatform.errors.generic"))
      },
    },
  )

  if (!isActive) {
    return (
      <DeleteCredentialDialog
        feature={label}
        isDeleting={remove.isPending}
        onConfirm={() =>
          remove.execute({
            provider,
            expectedVersion,
            expectedActive: isActive,
          })
        }
        triggerLabel={t("aiPlatform.provider.removeKey")}
        triggerProps={providerActionButtonProps}
      />
    )
  }

  return (
    <AlertDialog>
      <AlertDialogTrigger
        render={
          <Button
            {...providerActionButtonProps}
            type="button"
            variant="destructive"
          >
            {t("aiPlatform.provider.removeKey")}
          </Button>
        }
      />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("aiPlatform.provider.removeKeyTitle", { provider: label })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("aiPlatform.provider.removeKeyDescription", {
              provider: label,
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("actions.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            disabled={remove.isPending}
            onClick={() =>
              remove.execute({
                provider,
                expectedVersion,
                expectedActive: isActive,
              })
            }
          >
            {t("aiPlatform.provider.removeKey")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
