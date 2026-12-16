"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import type { ConversionSetupStepKey } from "@chatbotx.io/business/conversions/setup-vocabulary"
import {
  hasConnection,
  isMetaSetup,
} from "@chatbotx.io/business/conversions/setup-vocabulary"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { ExternalLinkIcon, ListPlusIcon, Settings2Icon } from "lucide-react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { googleAdsSettingsPath } from "@/features/integration-google-ads/lib/constants"
import { useWorkspaceId } from "@/hooks/routing"
import {
  useConversionDestination,
  useConversionRules,
} from "../hooks/use-conversions"
import { disabledReasonFor, disabledReasonKey } from "../lib/access"
import { ownRulesOf } from "../lib/destination-rules"
import {
  canDisconnectDestination,
  classificationDotClass,
  destinationKindOf,
  fixActionLabelKey,
  setupStepLabelKey,
  statusLabelKey,
  stepDisplayStatus,
  stepStatusKey,
} from "../lib/destination-status"
import { destinationKindLabelKey } from "../lib/event-display"
import { isDestinationNotFound } from "../lib/event-errors"
import { conversionsEventsPath } from "../lib/event-filters"
import { AutoSendRuleList } from "./auto-send-rule-list"
import { useConversionsAccess } from "./conversions-access-provider"
import { ConversionsDrawer } from "./conversions-drawer"
import { DisabledReasonHint } from "./disabled-reason-hint"

type DestinationDrawerProps = {
  destinationKey: string
  onClose: () => void
  onSendEvent: (destinationKey: string) => void
  onOpenWizard: (step: ConversionSetupStepKey) => void
  onEdit: (destinationKey: string) => void
}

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

/** The destination's Auto send rules in their own box: switch, edit, test and delete each one; Add rule in the header. */
function AutoSend({
  destination,
  onOpenWizard,
}: {
  destination: ConversionDestinationItem
  onOpenWizard: (step: ConversionSetupStepKey) => void
}) {
  const t = useTranslations()
  const access = useConversionsAccess()
  const writeReason = disabledReasonFor(access, "write")
  const rules = useConversionRules()
  const { enabled, total } = destination.autoSendRules
  let list: ReactNode = (
    <AutoSendRuleList
      layout="rows"
      presetDestinationKey={destination.destinationKey}
      rules={ownRulesOf(rules.data?.data ?? [], destination)}
    />
  )
  if (rules.isPending) {
    list = <Skeleton className="h-10 w-full" />
  } else if (total === 0) {
    list = (
      <p className="text-muted-foreground text-sm">
        {t("conversions.destinations.noRules")}
      </p>
    )
  }
  return (
    <section className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <h3 className="font-medium text-sm">
            {t("conversions.autoSend.title")}
          </h3>
          {total > 0 ? (
            <span className="text-muted-foreground text-xs">
              {t("conversions.destinations.autoSendValue", { enabled, total })}
            </span>
          ) : null}
        </div>
        {hasConnection(destination.setup) ? (
          <Button
            disabled={writeReason !== null}
            onClick={() => onOpenWizard("whenToSend")}
            size="sm"
            title={writeReason ? t(disabledReasonKey[writeReason]) : undefined}
            type="button"
            variant="outline"
          >
            <ListPlusIcon />
            {t("conversions.destinations.actions.addRule")}
          </Button>
        ) : null}
      </div>
      {list}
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
  const destination = query.data
  const kind = destination ? destinationKindOf(destination) : null
  const writeReason = disabledReasonFor(access, "write")
  // Connection settings (dataset, test mode, Disconnect) live only in Edit connection.
  const canEdit = destination
    ? canDisconnectDestination(destination) && destination.channel !== null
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
            {canEdit ? (
              <Button
                onClick={() => onEdit(destination.destinationKey)}
                size="sm"
                type="button"
                variant="outline"
              >
                <Settings2Icon aria-hidden="true" />
                {t("conversions.destinations.actions.edit")}
              </Button>
            ) : null}
          </div>
          <DisabledReasonHint reason={writeReason} />
          {destination.platform === "google" ? null : (
            <>
              <StepList destination={destination} onOpenWizard={onOpenWizard} />
              <AutoSend destination={destination} onOpenWizard={onOpenWizard} />
            </>
          )}
          {destination.platform === "google" && access.canManageAds ? (
            <Button
              nativeButton={false}
              render={<Link href={googleAdsSettingsPath(workspaceId)} />}
              variant="outline"
            >
              {t("conversions.destinations.openGoogleSettings")}
              <ExternalLinkIcon aria-hidden="true" />
            </Button>
          ) : null}
        </>
      ) : null}
    </ConversionsDrawer>
  )
}
