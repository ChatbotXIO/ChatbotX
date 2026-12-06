"use client"

import { classifyingReason } from "@chatbotx.io/business/conversions/setup-vocabulary"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useTranslations } from "next-intl"
import { CapiConnectedCard } from "@/features/meta-conversions/components/capi-connected-card"
import { CapiTestEventCard } from "@/features/meta-conversions/components/capi-test-event-card"
import {
  type CapiStatus,
  getCapiStatus,
} from "@/features/meta-conversions/lib/capi-status"
import { useWorkspaceId } from "@/hooks/routing"
import {
  useConversionDestination,
  useInvalidateConversions,
} from "../hooks/use-conversions"
import { disabledReasonFor } from "../lib/access"
import { disconnectActions } from "../lib/capi-channel-actions"
import {
  classificationBadgeClass,
  classificationDotClass,
  reasonHelpKey,
  statusLabelKey,
} from "../lib/destination-status"
import { channelKindLabelKey } from "../lib/event-display"
import { isDestinationNotFound } from "../lib/event-errors"
import { useConversionsAccess } from "./conversions-access-provider"
import {
  DestinationConnectButton,
  type WhatsappConnectData,
} from "./destination-connect-button"
import { DisabledReasonHint } from "./disabled-reason-hint"
import { SectionError } from "./section-error"

const statusDescriptionKey = {
  ready: "metaConversions.statusDescriptions.ready",
  reconnect: "metaConversions.statusDescriptions.reconnect",
  notConnected: "metaConversions.statusDescriptions.notConnected",
  unsupported: "metaConversions.statusDescriptions.unsupported",
} as const satisfies Record<CapiStatus, string>

type EditDestinationDialogProps = {
  destinationKey: string
  whatsapp: WhatsappConnectData
  onClose: () => void
}

/**
 * The one editor of a connected Meta destination's Conversions API settings
 * (moved here from the integration's Ads tab): status, dataset, Disconnect, the
 * Events Manager links and the Test events helper. Every control is for workspace
 * admins; on an expired trial only Disconnect stays available (invariant 14).
 */
export function EditDestinationDialog({
  destinationKey,
  whatsapp,
  onClose,
}: EditDestinationDialogProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const invalidate = useInvalidateConversions()
  const query = useConversionDestination(destinationKey, onClose)
  const destination = query.data
  const adminReason = disabledReasonFor(access, "admin")
  const cleanupReason = disabledReasonFor(access, "cleanup")

  if (isDestinationNotFound(query.error)) {
    return null
  }

  const { channel } = destination ?? {}
  let body = <Skeleton className="h-40 w-full" />
  if (query.isError) {
    body = (
      <SectionError
        onRetry={() => query.refetch()}
        title={t("metaConversions.status.title")}
      />
    )
  } else if (destination && channel) {
    const reason = classifyingReason(destination.setup)
    const status = getCapiStatus({
      connection: reason === "reconnect" ? "reconnect" : "connected",
    })
    // The badge reads the same server-derived setup state as the list ("Test mode
    // on" while Page-wide test mode is on, not "Ready"); the sentence under it says why.
    const helpKey = reason ? reasonHelpKey[reason] : null
    // Page-wide test mode is a warning (events are held back on purpose), not an error.
    const tone =
      reason === "testModeOn"
        ? "setupNotFinished"
        : destination.setup.classification
    const datasetId = destination.details?.datasetId ?? null
    body = (
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="max-w-prose text-muted-foreground text-sm">
            {t(helpKey ?? statusDescriptionKey[status])}
          </p>
          <Badge
            className={cn("gap-2", classificationBadgeClass[tone])}
            variant="outline"
          >
            <span
              aria-hidden="true"
              className={cn(
                "size-2 rounded-full",
                classificationDotClass[tone],
              )}
            />
            {t(statusLabelKey(destination.setup))}
          </Badge>
        </div>
        <CapiConnectedCard
          datasetId={datasetId}
          disconnectAction={disconnectActions[channel]}
          disconnectDisabled={cleanupReason !== null}
          integrationId={destination.integrationId}
          onDisconnected={() => {
            invalidate()
            onClose()
          }}
          workspaceId={workspaceId}
        />
        {reason === "reconnect" ? (
          <div>
            <DestinationConnectButton
              destination={destination}
              disabled={adminReason !== null}
              isReconnect
              onChanged={invalidate}
              whatsapp={whatsapp}
            />
          </div>
        ) : null}
        <CapiTestEventCard
          channel={channel}
          datasetId={datasetId}
          disabled={adminReason !== null}
          integrationId={destination.integrationId}
          onChanged={invalidate}
          testEventCode={destination.details?.testEventCode ?? null}
          workspaceId={workspaceId}
        />
        {/* Disconnect is open to admins on an expired trial; the rest is not: the one hint names the stricter reason. */}
        <DisabledReasonHint reason={adminReason} />
      </div>
    )
  }

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("conversions.edit.title")}</DialogTitle>
          <DialogDescription>
            {destination && channel
              ? `${t(channelKindLabelKey(channel))} · ${destination.name}`
              : t("conversions.destinations.columns.destination")}
          </DialogDescription>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  )
}
