"use client"

import type { leadSignalDestinationSchema } from "@chatbotx.io/business/ads-lead-signal/schema"
import type { AdsLeadSignalStage } from "@chatbotx.io/database/partials"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import type { z } from "zod"
import {
  useLeadSignalDestinations,
  useLeadSignalMutations,
} from "@/features/ads/hooks/use-lead-signals"
import {
  SIGNAL_NEEDS_KEY,
  SIGNAL_TEST_CODE_KEY,
} from "@/features/ads/lib/lead-signal-view"
import { LEAD_NETWORK_KEY, LEAD_STATUS_KEY } from "@/features/ads/lib/lead-view"
import { googleAdsSettingsPath } from "@/features/integration-google-ads/lib/constants"
import { useWorkspaceId } from "@/hooks/routing"
import { disabledReasonFor, disabledReasonKey } from "../lib/access"
import { useConversionsAccess } from "./conversions-access-provider"
import { SectionError } from "./section-error"

type Destination = z.infer<typeof leadSignalDestinationSchema>

const NOT_SENT = "none"

/** The action chosen for each stage, as the select values it (`none` = not sent). */
type Draft = Partial<Record<AdsLeadSignalStage, string>>

const draftOf = (destination: Destination): Draft =>
  Object.fromEntries(
    destination.supportedStages.map((stage) => [
      stage,
      destination.stages[stage]?.conversionActionId ?? NOT_SENT,
    ]),
  )

const isSameDraft = (left: Draft, right: Draft) =>
  Object.keys({ ...left, ...right }).every(
    (stage) =>
      (left[stage as AdsLeadSignalStage] ?? NOT_SENT) ===
      (right[stage as AdsLeadSignalStage] ?? NOT_SENT),
  )

function StageField({
  destination,
  disabled,
  onChange,
  stage,
  value,
}: {
  destination: Destination
  disabled: boolean
  onChange: (action: string) => void
  stage: AdsLeadSignalStage
  value: string
}) {
  const t = useTranslations()
  const id = useId()
  const items = [
    { value: NOT_SENT, label: t("ads.leadSignals.destinations.doNotSend") },
    ...destination.conversionActions.map((action) => ({
      value: action.id,
      label: action.name,
    })),
  ]
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <Label htmlFor={id}>
        {t("ads.leadSignals.destinations.stageAction", {
          stage: t(LEAD_STATUS_KEY[stage]),
        })}
      </Label>
      <Select
        disabled={disabled}
        items={items}
        onValueChange={(next) =>
          onChange(typeof next === "string" ? next : NOT_SENT)
        }
        value={value}
      >
        <SelectTrigger className="w-full" id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function ConfigurableDestination({
  destination,
}: {
  destination: Destination
}) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const writeReason = disabledReasonFor(access, "write")
  const mutations = useLeadSignalMutations(workspaceId)
  const saved = draftOf(destination)
  const [draft, setDraft] = useState<Draft>(saved)
  const isChanged = !isSameDraft(draft, saved)
  const adAccountId = destination.adAccountId ?? ""
  const testResult = mutations.testResult
  return (
    <div className="flex flex-col gap-3">
      {destination.needsSaveAgain ? (
        <p
          className="rounded-md border border-destructive/40 p-2 text-sm"
          role="status"
        >
          {t("ads.leadSignals.destinations.needsSaveAgain")}
        </p>
      ) : null}
      <div className="flex flex-col gap-3 sm:flex-row">
        {destination.supportedStages.map((stage) => (
          <StageField
            destination={destination}
            disabled={writeReason !== null || mutations.isSaving}
            key={stage}
            onChange={(action) => {
              mutations.resetTest()
              setDraft((current) => ({ ...current, [stage]: action }))
            }}
            stage={stage}
            value={draft[stage] ?? NOT_SENT}
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          className="min-h-11 sm:min-h-8"
          disabled={
            writeReason !== null ||
            !(isChanged || destination.needsSaveAgain) ||
            mutations.isSaving
          }
          onClick={() =>
            mutations.save({
              workspaceId,
              network: destination.network,
              adAccountId,
              stages: Object.fromEntries(
                destination.supportedStages.map((stage) => {
                  const action = draft[stage] ?? NOT_SENT
                  return [
                    stage,
                    action === NOT_SENT ? null : { conversionActionId: action },
                  ]
                }),
              ),
            })
          }
          size="sm"
          title={writeReason ? t(disabledReasonKey[writeReason]) : undefined}
          type="button"
        >
          {t("ads.leadSignals.destinations.save")}
        </Button>
        {destination.supportedStages
          .filter((stage) => destination.stages[stage])
          .map((stage) => (
            <Button
              className="min-h-11 sm:min-h-8"
              disabled={
                writeReason !== null || isChanged || mutations.isTesting
              }
              key={stage}
              onClick={() =>
                mutations.test({
                  workspaceId,
                  network: destination.network,
                  adAccountId,
                  stage,
                })
              }
              size="sm"
              type="button"
              variant="outline"
            >
              {t("ads.leadSignals.destinations.test.button", {
                stage: t(LEAD_STATUS_KEY[stage]),
              })}
            </Button>
          ))}
      </div>
      {testResult ? (
        <p
          className={
            testResult.ok
              ? "text-muted-foreground text-sm"
              : "text-destructive text-sm"
          }
          role="status"
        >
          {testResult.ok
            ? t("ads.leadSignals.destinations.test.ok")
            : t(SIGNAL_TEST_CODE_KEY[testResult.code])}
        </p>
      ) : null}
    </div>
  )
}

function DestinationCard({ destination }: { destination: Destination }) {
  const t = useTranslations()
  const network = Object.hasOwn(LEAD_NETWORK_KEY, destination.network)
    ? t(LEAD_NETWORK_KEY[destination.network as keyof typeof LEAD_NETWORK_KEY])
    : destination.network
  return (
    <li className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <span className="font-medium">{network}</span>
          {destination.adAccountId ? (
            <span className="truncate text-muted-foreground text-xs">
              {t("ads.leadSignals.destinations.account", {
                name: destination.adAccountName ?? destination.adAccountId,
              })}
            </span>
          ) : null}
        </div>
        {destination.availability.available ? null : (
          <Badge variant="outline">
            {t("ads.leadSignals.destinations.unavailable")}
          </Badge>
        )}
      </div>
      {destination.availability.available ? (
        <ConfigurableDestination
          destination={destination}
          key={`${destination.network}:${destination.adAccountId}:${JSON.stringify(destination.stages)}`}
        />
      ) : (
        <p className="text-muted-foreground text-sm">
          {t(SIGNAL_NEEDS_KEY[destination.availability.needs])}
        </p>
      )}
    </li>
  )
}

/**
 * Lead status: which stages of a lead (qualified, converted) each ad account tells its network,
 * and to which conversion action. A network that cannot send yet says what it needs.
 */
export function LeadStatusSection() {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const query = useLeadSignalDestinations(workspaceId)
  let body: React.ReactNode
  if (query.isPending) {
    body = <Skeleton className="h-28 w-full" />
  } else if (query.isError) {
    body = (
      <SectionError
        onRetry={() => query.refetch()}
        title={t("ads.leadSignals.destinations.title")}
      />
    )
  } else {
    const { destinations } = query.data
    const hasConfigurable = destinations.some(
      ({ availability }) => availability.available,
    )
    body = (
      <>
        {hasConfigurable ? null : (
          <p className="text-muted-foreground text-sm">
            {t("ads.leadSignals.destinations.noAccount")}{" "}
            {access.canManageAds ? (
              <Link
                className="font-medium text-foreground underline"
                href={googleAdsSettingsPath(workspaceId)}
              >
                {t("conversions.destinations.openGoogleSettings")}
              </Link>
            ) : null}
          </p>
        )}
        <ul className="grid gap-3 lg:grid-cols-2">
          {destinations.map((destination) => (
            <DestinationCard
              destination={destination}
              key={`${destination.network}:${destination.adAccountId}`}
            />
          ))}
        </ul>
      </>
    )
  }
  return (
    <section
      aria-labelledby="lead-status-title"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold text-base" id="lead-status-title">
          {t("ads.leadSignals.destinations.title")}
        </h2>
        <p className="max-w-prose text-muted-foreground text-sm">
          {t("ads.leadSignals.destinations.description")}
        </p>
      </div>
      {body}
    </section>
  )
}
