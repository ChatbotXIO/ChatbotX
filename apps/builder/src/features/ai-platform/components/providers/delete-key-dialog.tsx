"use client"

import { aiProviderLabels } from "@chatbotx.io/ai/models"
import type { PlatformAiProvider } from "@chatbotx.io/database/partials"
import {
  AlertDialog,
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

/**
 * Removes a provider's key. The running provider's key cannot be removed:
 * the dialog explains why and points to switching provider first.
 */
export function DeleteKeyDialog({
  scopeKind,
  provider,
  isActive,
}: {
  scopeKind: AiPlatformScopeKind
  provider: PlatformAiProvider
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
        onConfirm={() => remove.execute({ provider })}
        triggerLabel={t("aiPlatform.provider.removeKey")}
      />
    )
  }

  return (
    <AlertDialog>
      <AlertDialogTrigger
        render={
          <Button size="sm" type="button" variant="outline">
            {t("aiPlatform.provider.removeKey")}
          </Button>
        }
      />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("aiPlatform.provider.deleteBlockedTitle", { provider: label })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("aiPlatform.provider.deleteBlockedDescription", {
              provider: label,
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("actions.ok")}</AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
