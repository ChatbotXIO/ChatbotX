"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { useFormatter, useTranslations } from "next-intl"
import { AdsLeadFormArchive } from "./ads-lead-form-archive"
import { AdsLeadFormTestLead } from "./ads-lead-form-test-lead"
import type { AdsLeadFormSummary } from "./types"

const STATUS_KEY = {
  ACTIVE: "ads.leads.forms.status.active",
  ARCHIVED: "ads.leads.forms.status.archived",
  DRAFT: "ads.leads.forms.status.draft",
  DELETED: "ads.leads.forms.status.deleted",
} as const

const isKnownStatus = (status: string): status is keyof typeof STATUS_KEY =>
  Object.hasOwn(STATUS_KEY, status)

/** One lead form: its name, status, lead count and age, with the test lead and archive actions. */
export function AdsLeadFormRow({
  form,
  integrationId,
  workspaceId,
}: {
  form: AdsLeadFormSummary
  integrationId: string
  workspaceId: string
}) {
  const t = useTranslations()
  const format = useFormatter()
  const isArchived = form.status === "ARCHIVED"
  return (
    <li className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between sm:p-4">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate font-medium text-sm">{form.name}</span>
          {form.status ? (
            <Badge variant={isArchived ? "secondary" : "outline"}>
              {isKnownStatus(form.status)
                ? t(STATUS_KEY[form.status])
                : form.status}
            </Badge>
          ) : null}
        </div>
        <p className="text-muted-foreground text-xs">
          {form.leadsCount === null
            ? null
            : `${t("ads.leads.forms.leadsCount", { count: form.leadsCount })} · `}
          {form.createdAt
            ? t("ads.leads.forms.created", {
                date: format.dateTime(new Date(form.createdAt), {
                  dateStyle: "medium",
                }),
              })
            : null}
        </p>
      </div>
      {isArchived ? null : (
        <div className="flex flex-wrap gap-2">
          <AdsLeadFormTestLead
            formId={form.id}
            integrationId={integrationId}
            workspaceId={workspaceId}
          />
          <AdsLeadFormArchive
            formId={form.id}
            formName={form.name}
            integrationId={integrationId}
            workspaceId={workspaceId}
          />
        </div>
      )}
    </li>
  )
}
