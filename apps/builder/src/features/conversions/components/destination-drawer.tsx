"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import type { ConversionSetupStepKey } from "@chatbotx.io/business/conversions/setup-vocabulary"
import {
  hasConnection,
  isMetaSetup,
} from "@chatbotx.io/business/conversions/setup-vocabulary"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { ExternalLinkIcon } from "lucide-react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import { CapiDisconnectDialog } from "@/features/meta-conversions/components/capi-disconnect-dialog"
import { useWorkspaceId } from "@/hooks/routing"
import {
  useConversionDestination,
  useConversionRules,
  useInvalidateConversions,
} from "../hooks/use-conversions"
import { disabledReasonFor } from "../lib/access"
import { disconnectActions } from "../lib/capi-channel-actions"
import { ownRulesOf } from "../lib/destination-rules"
import {
  canDisconnectDestination,
  classificationDotClass,
  destinationKindOf,
  fixActionLabelKey,
  setupStepLabelKey,
  statusLabelKey,
  stepDisplayStatus,
} from "../lib/destination-status"
import {
  channelKindLabelKey,
  destinationKindLabelKey,
} from "../lib/event-display"
import { isDestinationNotFound } from "../lib/event-errors"
import { conversionsEventsPath } from "../lib/event-filters"
import { describeRule } from "../lib/rule-sentence"
import { useConversionsAccess } from "./conversions-access-provider"
import { ConversionsDrawer } from "./conversions-drawer"
import { DisabledReasonHint } from "./disabled-reason-hint"
import { TechnicalDetails } from "./drawer-technical"

type DestinationDrawerProps = {
  destinationKey: string
  onClose: () => void
  onSendEvent: (destinationKey: string) => void
  onOpenWizard: (step: ConversionSetupStepKey) => void
  onEdit: (destinationKey: string) => void
}

const stepStatusKey = {
  done: "conversions.drawer.stepStatus.done",
  actionNeeded: "conversions.drawer.stepStatus.actionNeeded",
  blocked: "conversions.drawer.stepStatus.blocked",
  waiting: "conversions.drawer.stepStatus.waiting",
  recommended: "conversions.drawer.stepStatus.recommended",
} as const

function Numbers({ destination }: { destination: ConversionDestinationItem }) {
  const t = useTranslations()
  const format = useFormatter()
  const cells = [
    {
      label: t("conversions.drawer.sent"),
      value: destination.lifetime?.sent,
    },
    {
      label: t("conversions.drawer.failed"),
      value: destination.lifetime?.failed,
    },
    {
      label: t("conversions.destinations.columns.adCustomers"),
      value: destination.adCustomers30d,
    },
  ]
  return (
    <dl className="grid grid-cols-3 gap-2">
      {cells.map(({ label, value }) => (
        <div className="rounded-lg border p-3" key={label}>
          <dt className="text-muted-foreground text-xs">{label}</dt>
          <dd className="font-semibold text-lg tabular-nums">
            {value === undefined ? "—" : format.number(value)}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function StepList({
  destination,
  onOpenWizard,
}: {
  destination: ConversionDestinationItem
  onOpenWizard: (step: ConversionSetupStepKey) => void
}) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  if (!isMetaSetup(destination.setup)) {
    return null
  }
  return (
    <ol className="flex flex-col divide-y rounded-lg border">
      {destination.setup.steps.map((step) => (
        <li
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
          key={step.key}
        >
          <div className="flex flex-col">
            <span className="text-sm">{t(setupStepLabelKey[step.key])}</span>
            <span className="text-muted-foreground text-xs">
              {t(stepStatusKey[stepDisplayStatus(step)])}
            </span>
          </div>
          {step.fixAction === "viewEvents" ? (
            <Button
              nativeButton={false}
              render={
                <Link
                  href={conversionsEventsPath(workspaceId, {
                    destinations: [destination.destinationKey],
                    status: "failed",
                  })}
                />
              }
              size="sm"
              variant="outline"
            >
              {t(fixActionLabelKey.viewEvents)}
            </Button>
          ) : null}
          {step.fixAction && step.fixAction !== "viewEvents" ? (
            <Button
              onClick={() => onOpenWizard(step.key)}
              size="sm"
              type="button"
              variant="outline"
            >
              {t(fixActionLabelKey[step.fixAction])}
            </Button>
          ) : null}
        </li>
      ))}
    </ol>
  )
}

function AutoSend({ destination }: { destination: ConversionDestinationItem }) {
  const t = useTranslations()
  const format = useFormatter()
  const rules = useConversionRules()
  const own = ownRulesOf(rules.data?.data ?? [], destination)
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-medium text-sm">
        {destination.autoSendRules.total === 0
          ? t("conversions.destinations.noRules")
          : t("conversions.drawer.autoSend", {
              enabled: destination.autoSendRules.enabled,
              total: destination.autoSendRules.total,
            })}
      </h3>
      {rules.isPending ? (
        <Skeleton className="h-10 w-full" />
      ) : (
        <ul className="flex flex-col gap-1">
          {own.map((rule) => (
            <li
              className="flex items-center justify-between gap-2 text-sm"
              key={rule.id}
            >
              <span>{describeRule(t, format, rule)}</span>
              <Badge variant={rule.enabled ? "secondary" : "outline"}>
                {t(
                  rule.enabled
                    ? "conversions.wizard.rules.on"
                    : "conversions.wizard.rules.off",
                )}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** Everything about one destination in one place; opened by the row or by `?destination=`. */
export function DestinationDrawer({
  destinationKey,
  onClose,
  onSendEvent,
  onOpenWizard,
  onEdit,
}: DestinationDrawerProps) {
  const t = useTranslations()
  const format = useFormatter()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const query = useConversionDestination(destinationKey, onClose)
  const invalidate = useInvalidateConversions()
  const destination = query.data
  const kind = destination ? destinationKindOf(destination) : null
  const cleanupReason = disabledReasonFor(access, "cleanup")
  const writeReason = disabledReasonFor(access, "write")
  const canDisconnect = destination
    ? canDisconnectDestination(destination)
    : false
  const isUnavailable = query.isError || !(query.isPending || destination)

  return (
    <ConversionsDrawer
      description={
        kind
          ? t(destinationKindLabelKey[kind])
          : t("conversions.destinations.columns.destination")
      }
      errorTitle={t("conversions.destinations.columns.destination")}
      isNotFound={isDestinationNotFound(query.error)}
      isPending={query.isPending}
      isUnavailable={isUnavailable}
      onClose={onClose}
      onRetry={() => query.refetch()}
      title={
        destination?.name ?? t("conversions.destinations.columns.destination")
      }
    >
      {destination ? (
        <>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="flex items-center gap-2 font-medium">
              <span
                aria-hidden="true"
                className={cn(
                  "size-2 rounded-full",
                  classificationDotClass[destination.setup.classification],
                )}
              />
              {t(statusLabelKey(destination.setup))}
            </span>
            <span className="text-muted-foreground">
              {destination.lastSentAt
                ? t("conversions.drawer.lastSent", {
                    when: format.dateTime(destination.lastSentAt, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    }),
                  })
                : t("conversions.drawer.neverSent")}
            </span>
          </div>
          <Numbers destination={destination} />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              nativeButton={false}
              render={
                <Link
                  href={conversionsEventsPath(workspaceId, {
                    destinations: [destination.destinationKey],
                  })}
                />
              }
              size="sm"
              variant="outline"
            >
              {t("conversions.events.viewAll")}
            </Button>
            {destination.platform === "google" ||
            !hasConnection(destination.setup) ? null : (
              <Button
                disabled={writeReason !== null}
                onClick={() => onSendEvent(destination.destinationKey)}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("conversions.events.sendEvent")}
              </Button>
            )}
          </div>
          <DisabledReasonHint reason={writeReason} />
          {destination.platform === "google" ? (
            <Button
              nativeButton={false}
              render={
                <Link
                  href={`/space/${workspaceId}/settings/integrations/google-ads`}
                />
              }
              variant="outline"
            >
              {t("conversions.destinations.openGoogleSettings")}
              <ExternalLinkIcon aria-hidden="true" />
            </Button>
          ) : (
            <>
              <StepList destination={destination} onOpenWizard={onOpenWizard} />
              <AutoSend destination={destination} />
              <TechnicalDetails
                destination={destination}
                onChanged={invalidate}
              />
              {canDisconnect && destination.channel ? (
                <div className="flex flex-col items-start gap-1 border-t pt-4">
                  <Button
                    onClick={() => onEdit(destination.destinationKey)}
                    type="button"
                    variant="outline"
                  >
                    {t("conversions.destinations.actions.edit")}
                  </Button>
                  <CapiDisconnectDialog
                    disabled={cleanupReason !== null}
                    disconnectAction={disconnectActions[destination.channel]}
                    featureLabel={`${t(channelKindLabelKey(destination.channel))} · ${destination.name}`}
                    integrationId={destination.integrationId}
                    onDisconnected={invalidate}
                    workspaceId={workspaceId}
                  />
                  <DisabledReasonHint reason={cleanupReason} />
                </div>
              ) : null}
            </>
          )}
        </>
      ) : null}
    </ConversionsDrawer>
  )
}
