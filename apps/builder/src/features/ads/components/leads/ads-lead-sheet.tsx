"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@chatbotx.io/ui/components/ui/sheet"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { type UseQueryResult, useQuery } from "@tanstack/react-query"
import { useFormatter, useTranslations } from "next-intl"
import { useId, useState } from "react"
import { orpc } from "@/lib/orpc/query"
import type { useAdsLeadMutations } from "../../hooks/use-ads-lead-mutations"
import {
  isKnownLeadStatus,
  isLeadChangeable,
  isLeadValueChange,
  LEAD_STATUS_KEY,
  trimLeadValue,
} from "../../lib/lead-view"
import { AdsLeadEraseDialog } from "./ads-lead-erase-dialog"
import { AdsLeadSignals } from "./ads-lead-signals"
import { useLeadLabels } from "./ads-leads-list"
import type { AdsLeadDetail } from "./types"

const VALUE_PATTERN = /^\d{1,14}(\.\d{1,6})?$/
const CURRENCY_PATTERN = /^[A-Z]{3}$/

function ValueForm({
  lead,
  mutations,
}: {
  lead: AdsLeadDetail
  mutations: ReturnType<typeof useAdsLeadMutations>
}) {
  const t = useTranslations()
  const valueId = useId()
  const currencyId = useId()
  const [value, setValue] = useState(
    lead.value === null ? "" : trimLeadValue(lead.value),
  )
  const [currency, setCurrency] = useState(lead.currency ?? "")
  const isCleared = value === "" && currency === ""
  const isValid =
    isCleared || (VALUE_PATTERN.test(value) && CURRENCY_PATTERN.test(currency))
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        mutations.changeValue({
          leadId: lead.id,
          value: isCleared ? null : value,
          currency: isCleared ? null : currency,
          version: lead.version,
        })
      }}
    >
      <div className="flex gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <label className="text-muted-foreground text-xs" htmlFor={valueId}>
            {t("ads.leads.sheet.value")}
          </label>
          <Input
            id={valueId}
            inputMode="decimal"
            onChange={(event) => setValue(event.target.value.trim())}
            placeholder="1250000"
            value={value}
          />
        </div>
        <div className="flex w-24 flex-col gap-1">
          <label className="text-muted-foreground text-xs" htmlFor={currencyId}>
            {t("ads.leads.sheet.currency")}
          </label>
          <Input
            id={currencyId}
            maxLength={3}
            onChange={(event) => setCurrency(event.target.value.toUpperCase())}
            placeholder="VND"
            value={currency}
          />
        </div>
      </div>
      {isValid ? null : (
        <p className="text-destructive text-xs" role="alert">
          {t("ads.leads.sheet.valueInvalid")}
        </p>
      )}
      <Button
        className="self-start"
        disabled={!isValid || mutations.isSettingValue}
        size="sm"
        type="submit"
      >
        {t("ads.leads.sheet.saveValue")}
      </Button>
    </form>
  )
}

function LeadAnswers({ lead }: { lead: AdsLeadDetail }) {
  const t = useTranslations()
  if (lead.erased) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("ads.leads.sheet.erasedNote")}
      </p>
    )
  }
  if (!lead.answers || lead.answers.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("ads.leads.sheet.noAnswers")}
      </p>
    )
  }
  return (
    <dl className="flex flex-col gap-2 text-sm">
      {lead.answers.map((answer) => (
        <div key={answer.name}>
          <dt className="text-muted-foreground text-xs">{answer.name}</dt>
          <dd className="break-words">{answer.values.join(", ")}</dd>
        </div>
      ))}
    </dl>
  )
}

function LeadDetail({
  canErase,
  lead,
  mutations,
  onErased,
  workspaceId,
}: {
  canErase: boolean
  lead: AdsLeadDetail
  mutations: ReturnType<typeof useAdsLeadMutations>
  onErased: () => void
  workspaceId: string
}) {
  const t = useTranslations()
  const format = useFormatter()
  const labels = useLeadLabels()
  const changeable = isLeadChangeable(lead)
  const statusLabel = (status: string) =>
    isKnownLeadStatus(status) ? t(LEAD_STATUS_KEY[status]) : status
  const historyLabel = (change: AdsLeadDetail["history"][number]) => {
    if (isLeadValueChange(change)) {
      return t("ads.leads.sheet.valueChanged")
    }
    return change.fromStatus
      ? `${statusLabel(change.fromStatus)} → ${statusLabel(change.toStatus)}`
      : statusLabel(change.toStatus)
  }
  return (
    <div className="flex flex-col gap-5 overflow-y-auto px-4 pb-6">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">
          {t("ads.leads.sheet.network")}
        </dt>
        <dd>{labels.network(lead.network)}</dd>
        <dt className="text-muted-foreground">{t("ads.leads.sheet.form")}</dt>
        <dd className="break-words">{lead.formName ?? lead.formId ?? "-"}</dd>
        <dt className="text-muted-foreground">{t("ads.leads.sheet.ad")}</dt>
        <dd className="break-words">{lead.adName ?? lead.adId ?? "-"}</dd>
        <dt className="text-muted-foreground">
          {t("ads.leads.sheet.campaign")}
        </dt>
        <dd className="break-words">
          {lead.campaignName ?? lead.campaignId ?? "-"}
        </dd>
        <dt className="text-muted-foreground">
          {t("ads.leads.sheet.contact")}
        </dt>
        <dd className="break-all">
          {lead.contactId ? (
            <span>{lead.contactId}</span>
          ) : (
            t("ads.leads.sheet.noContact")
          )}
        </dd>
      </dl>
      {lead.failureReason ? (
        <p
          className="rounded-md border border-destructive/40 p-2 text-sm"
          role="status"
        >
          {t("ads.leads.sheet.failureReason", { reason: lead.failureReason })}
        </p>
      ) : null}

      <section
        aria-labelledby={`${lead.id}-status`}
        className="flex flex-col gap-2"
      >
        <h3 className="font-medium text-sm" id={`${lead.id}-status`}>
          {t("ads.leads.sheet.statusTitle")}
        </h3>
        <div className="flex flex-wrap gap-2">
          {(
            Object.keys(LEAD_STATUS_KEY) as (keyof typeof LEAD_STATUS_KEY)[]
          ).map((status) => (
            <Button
              aria-pressed={lead.status === status}
              disabled={!changeable || mutations.isChanging}
              key={status}
              onClick={() =>
                lead.status === status
                  ? undefined
                  : mutations.changeStatus({
                      leadId: lead.id,
                      status,
                      version: lead.version,
                    })
              }
              size="sm"
              type="button"
              variant={lead.status === status ? "default" : "outline"}
            >
              {t(LEAD_STATUS_KEY[status])}
            </Button>
          ))}
        </div>
        {changeable ? null : (
          <p className="text-muted-foreground text-xs">
            {t("ads.leads.sheet.notChangeable")}
          </p>
        )}
      </section>

      {changeable ? (
        <ValueForm key={lead.version} lead={lead} mutations={mutations} />
      ) : null}

      {lead.isTest ? null : (
        <AdsLeadSignals lead={lead} workspaceId={workspaceId} />
      )}

      <section
        aria-labelledby={`${lead.id}-answers`}
        className="flex flex-col gap-2"
      >
        <h3 className="font-medium text-sm" id={`${lead.id}-answers`}>
          {t("ads.leads.sheet.answers")}
        </h3>
        <LeadAnswers lead={lead} />
      </section>

      <section
        aria-labelledby={`${lead.id}-history`}
        className="flex flex-col gap-2"
      >
        <h3 className="font-medium text-sm" id={`${lead.id}-history`}>
          {t("ads.leads.sheet.history")}
        </h3>
        <ol className="flex flex-col gap-1 text-sm">
          {lead.history.map((change) => (
            <li
              className="flex flex-wrap items-center gap-x-2 gap-y-1"
              key={`${change.version}-${change.toStatus}`}
            >
              <Badge variant="outline">{historyLabel(change)}</Badge>
              <span className="text-muted-foreground text-xs">
                {format.dateTime(new Date(change.createdAt), {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </span>
            </li>
          ))}
        </ol>
      </section>

      {canErase && !lead.erased ? (
        <AdsLeadEraseDialog
          leadId={lead.id}
          onErased={onErased}
          workspaceId={workspaceId}
        />
      ) : null}
    </div>
  )
}

function LeadSheetBody({
  canErase,
  mutations,
  onClose,
  query,
  workspaceId,
}: {
  canErase: boolean
  mutations: ReturnType<typeof useAdsLeadMutations>
  onClose: () => void
  query: UseQueryResult<AdsLeadDetail, unknown>
  workspaceId: string
}) {
  const t = useTranslations()
  if (query.isPending) {
    return (
      <div aria-busy="true" className="flex flex-col gap-3 p-4">
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
      </div>
    )
  }
  if (query.isError) {
    return (
      <div className="flex flex-col items-start gap-2 p-4" role="alert">
        <p className="text-sm">{t("ads.leads.sheet.loadError")}</p>
        <Button
          onClick={() => query.refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("ads.leads.retry")}
        </Button>
      </div>
    )
  }
  return (
    <LeadDetail
      canErase={canErase}
      lead={query.data}
      mutations={mutations}
      onErased={onClose}
      workspaceId={workspaceId}
    />
  )
}

/** One lead in a side sheet: where it came from, its status and value, the answers (personal data) and the status history. */
export function AdsLeadSheet({
  canErase,
  leadId,
  mutations,
  onClose,
  workspaceId,
}: {
  canErase: boolean
  leadId: string | null
  mutations: ReturnType<typeof useAdsLeadMutations>
  onClose: () => void
  workspaceId: string
}) {
  const t = useTranslations()
  const query = useQuery({
    ...orpc.adsAPI.getLead.queryOptions({
      input: { workspaceId, leadId: leadId ?? "" },
    }),
    enabled: leadId !== null,
  })
  return (
    <Sheet
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
      open={leadId !== null}
    >
      <SheetContent className="w-full gap-0 sm:max-w-lg">
        <SheetHeader className="border-b">
          <SheetTitle>{t("ads.leads.sheet.title")}</SheetTitle>
          <SheetDescription>
            {t("ads.leads.sheet.description")}
          </SheetDescription>
        </SheetHeader>
        <LeadSheetBody
          canErase={canErase}
          mutations={mutations}
          onClose={onClose}
          query={query}
          workspaceId={workspaceId}
        />
      </SheetContent>
    </Sheet>
  )
}
