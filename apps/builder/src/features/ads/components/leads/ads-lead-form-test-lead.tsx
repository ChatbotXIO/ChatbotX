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
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { FlaskConicalIcon, Loader2Icon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { leadErrorCode, leadErrorKey } from "../../lib/lead-view"

const TEST_LEAD_EXISTS = "adsLeadTestLeadExists"

/**
 * "Send a test lead": Meta allows one per form, so when one exists the person is asked to delete
 * it and send a new one (the old one is read from Meta first, never guessed). The test lead then
 * arrives through the normal intake and shows in the Leads tab tagged as a test.
 */
export function AdsLeadFormTestLead({
  formId,
  integrationId,
  workspaceId,
}: {
  formId: string
  integrationId: string
  workspaceId: string
}) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const [isAskingToReplace, setIsAskingToReplace] = useState(false)
  const input = { workspaceId, integrationId, formId }
  const onSent = () => {
    setIsAskingToReplace(false)
    toast.success(t("ads.leads.forms.testLead.sent"), {
      action: (
        <Link
          className="font-medium underline"
          href={`/space/${workspaceId}/ads/leads?tab=leads&test=true`}
        >
          {t("ads.leads.forms.testLead.view")}
        </Link>
      ),
    })
    queryClient.invalidateQueries({ queryKey: orpc.adsAPI.key() })
  }
  const send = useMutation(
    orpc.adsAPI.createLeadFormTestLead.mutationOptions({
      onSuccess: onSent,
      onError: (error) =>
        leadErrorCode(error) === TEST_LEAD_EXISTS
          ? setIsAskingToReplace(true)
          : toast.error(t(leadErrorKey(error))),
    }),
  )
  const replace = useMutation({
    mutationFn: async () => {
      const { testLeads } = await orpc.adsAPI.getLeadFormTestLead.call(input)
      for (const testLead of testLeads) {
        await orpc.adsAPI.deleteLeadFormTestLead.call({
          ...input,
          leadId: testLead.id,
        })
      }
      return await orpc.adsAPI.createLeadFormTestLead.call(input)
    },
    onSuccess: onSent,
    onError: (error) => {
      setIsAskingToReplace(false)
      toast.error(t(leadErrorKey(error)))
    },
  })
  return (
    <>
      <Button
        className="min-h-11"
        disabled={send.isPending}
        onClick={() => send.mutate(input)}
        size="sm"
        type="button"
        variant="outline"
      >
        {send.isPending ? (
          <Loader2Icon
            aria-hidden="true"
            className="size-4 animate-spin motion-reduce:animate-none"
          />
        ) : (
          <FlaskConicalIcon aria-hidden="true" className="size-4" />
        )}
        {t("ads.leads.forms.testLead.button")}
      </Button>
      <AlertDialog onOpenChange={setIsAskingToReplace} open={isAskingToReplace}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("ads.leads.forms.testLead.exists.title")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("ads.leads.forms.testLead.exists.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("actions.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={replace.isPending}
              onClick={(event) => {
                event.preventDefault()
                replace.mutate()
              }}
            >
              {t("ads.leads.forms.testLead.exists.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
