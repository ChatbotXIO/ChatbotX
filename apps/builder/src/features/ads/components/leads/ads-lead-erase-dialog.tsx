"use client"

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
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Trash2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { leadErrorKey } from "../../lib/lead-view"

/** Erasing a lead's personal data for good; asked first because it cannot be undone. Only a super admin sees it. */
export function AdsLeadEraseDialog({
  leadId,
  onErased,
  workspaceId,
}: {
  leadId: string
  onErased: () => void
  workspaceId: string
}) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const erase = useMutation(
    orpc.adsAPI.eraseLead.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: orpc.adsAPI.key() })
        toast.success(t("ads.leads.erase.done"))
        onErased()
      },
      onError: (error) => toast.error(t(leadErrorKey(error))),
    }),
  )
  return (
    <AlertDialog>
      <AlertDialogTrigger
        render={
          <Button
            className="self-start"
            size="sm"
            type="button"
            variant="outline"
          />
        }
      >
        <Trash2Icon aria-hidden="true" className="size-4" />
        {t("ads.leads.erase.button")}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("ads.leads.erase.title")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("ads.leads.erase.description")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("actions.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-white hover:bg-destructive/90"
            disabled={erase.isPending}
            onClick={(event) => {
              event.preventDefault()
              erase.mutate({ workspaceId, leadId })
            }}
          >
            {t("ads.leads.erase.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
