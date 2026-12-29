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
import { ArchiveIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { leadErrorKey } from "../../lib/lead-view"

/** Archives a form after a confirmation; Meta never deletes forms and its leads stay. */
export function AdsLeadFormArchive({
  formId,
  formName,
  integrationId,
  workspaceId,
}: {
  formId: string
  formName: string
  integrationId: string
  workspaceId: string
}) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const [isOpen, setIsOpen] = useState(false)
  const archive = useMutation(
    orpc.adsAPI.archiveLeadForm.mutationOptions({
      onSuccess: () => {
        setIsOpen(false)
        toast.success(t("ads.leads.forms.archive.done"))
      },
      onError: (error) => toast.error(t(leadErrorKey(error))),
      onSettled: () =>
        queryClient.invalidateQueries({ queryKey: orpc.adsAPI.key() }),
    }),
  )
  return (
    <AlertDialog onOpenChange={setIsOpen} open={isOpen}>
      <AlertDialogTrigger
        render={
          <Button
            className="min-h-11"
            size="sm"
            type="button"
            variant="outline"
          />
        }
      >
        <ArchiveIcon aria-hidden="true" className="size-4" />
        {t("ads.leads.forms.archive.button")}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("ads.leads.forms.archive.title", { name: formName })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("ads.leads.forms.archive.description")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("actions.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            disabled={archive.isPending}
            onClick={(event) => {
              event.preventDefault()
              archive.mutate({ workspaceId, integrationId, formId })
            }}
          >
            {t("ads.leads.forms.archive.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
