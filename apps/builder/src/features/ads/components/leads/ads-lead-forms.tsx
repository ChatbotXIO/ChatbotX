"use client"

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { PlusIcon, RefreshCwIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { leadErrorKey, leadErrorKeyOfCode } from "../../lib/lead-view"
import { AdsLeadFormCreateDialog } from "./ads-lead-form-create-dialog"
import { AdsLeadFormRow } from "./ads-lead-form-row"

const SKELETON_KEYS = ["a", "b", "c"] as const

/**
 * Ads > Leads > Forms: the lead forms of the connected Pages as Meta reports them (status, lead
 * count), a short wizard to make one, and per form a test lead and archive. Each Page is its own
 * block, so a Page whose forms cannot be read says so without hiding the others.
 */
export function AdsLeadForms({ workspaceId }: { workspaceId: string }) {
  const t = useTranslations()
  const [isCreating, setIsCreating] = useState(false)
  const queryClient = useQueryClient()
  const listOptions = orpc.adsAPI.listLeadForms.queryOptions({
    input: { workspaceId },
  })
  const list = useQuery(listOptions)
  // "Refresh" reads Meta again instead of the few-minute copy, and puts the answer in the list.
  const refresh = useMutation({
    mutationFn: () =>
      orpc.adsAPI.listLeadForms.call({ workspaceId, refresh: true }),
    onSuccess: (data) => queryClient.setQueryData(listOptions.queryKey, data),
    onError: (error) => toast.error(t(leadErrorKey(error))),
  })

  if (list.isPending) {
    return (
      <div aria-busy="true" className="flex flex-col gap-2">
        {SKELETON_KEYS.map((key) => (
          <Skeleton className="h-16" key={key} />
        ))}
      </div>
    )
  }
  if (list.isError) {
    return (
      <Alert role="alert">
        <AlertTitle>{t("ads.leads.forms.loadError.title")}</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          {t("ads.leads.forms.loadError.body")}
          <Button
            onClick={() => list.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("ads.leads.retry")}
          </Button>
        </AlertDescription>
      </Alert>
    )
  }
  const { pages } = list.data
  if (pages.length === 0) {
    return (
      <p className="py-8 text-center text-muted-foreground text-sm">
        {t("ads.leads.forms.noPages")}
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-muted-foreground text-sm">
          {t("ads.leads.forms.intro")}
        </p>
        <div className="flex gap-2">
          <Button
            className="min-h-11"
            disabled={refresh.isPending}
            onClick={() => refresh.mutate()}
            type="button"
            variant="outline"
          >
            <RefreshCwIcon
              aria-hidden="true"
              className={
                refresh.isPending
                  ? "size-4 animate-spin motion-reduce:animate-none"
                  : "size-4"
              }
            />
            {t("ads.leads.forms.refresh")}
          </Button>
          <Button
            className="min-h-11"
            onClick={() => setIsCreating(true)}
            type="button"
          >
            <PlusIcon aria-hidden="true" className="size-4" />
            {t("ads.leads.forms.createButton")}
          </Button>
        </div>
      </div>
      {pages.map((page) => (
        <section
          aria-labelledby={`lead-forms-page-${page.integrationId}`}
          className="flex flex-col gap-2"
          key={page.integrationId}
        >
          <h2
            className="font-semibold text-base"
            id={`lead-forms-page-${page.integrationId}`}
          >
            {page.pageName}
          </h2>
          {page.error ? (
            <Alert role="alert">
              <AlertDescription>
                {t(leadErrorKeyOfCode(page.error.code))}
              </AlertDescription>
            </Alert>
          ) : (
            <ul className="flex flex-col gap-2">
              {page.forms.map((form) => (
                <AdsLeadFormRow
                  form={form}
                  integrationId={page.integrationId}
                  key={form.id}
                  workspaceId={workspaceId}
                />
              ))}
            </ul>
          )}
        </section>
      ))}
      <AdsLeadFormCreateDialog
        onOpenChange={setIsCreating}
        open={isCreating}
        pages={pages.map(({ integrationId, pageName }) => ({
          integrationId,
          pageName,
        }))}
        workspaceId={workspaceId}
      />
    </div>
  )
}
