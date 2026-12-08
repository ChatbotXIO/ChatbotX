"use client"

import { classifyingReason } from "@chatbotx.io/business/conversions/setup-vocabulary"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { ExternalLinkIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { CapiDisconnectDialog } from "@/features/meta-conversions/components/capi-disconnect-dialog"
import { CapiTestEventCard } from "@/features/meta-conversions/components/capi-test-event-card"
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
import { ConnectionFacts, DatasetOverrides } from "./connection-settings"
import { useConversionsAccess } from "./conversions-access-provider"
import {
  DestinationConnectButton,
  type WhatsappConnectData,
} from "./destination-connect-button"
import { DisabledReasonHint } from "./disabled-reason-hint"
import { SectionError } from "./section-error"

type EditDestinationDialogProps = {
  destinationKey: string
  whatsapp: WhatsappConnectData
  /** Reopens this dialog, over what it was opened from, when a WhatsApp connect returns. */
  whatsappReturnParams: Record<string, string>
  onClose: () => void
}

/**
 * The one place a connected Meta destination's connection is read and changed
 * (moved here from the integration's Ads tab; the drawer only links here):
 * status, dataset, how it is connected and who changed it last, Events Manager,
 * reconnect, another dataset ID or your own dataset and token, Page-wide test
 * mode, and last, apart, Disconnect. Every control is for workspace
 * admins; on an expired trial only Disconnect stays available (invariant 14).
 */
export function EditDestinationDialog({
  destinationKey,
  whatsapp,
  whatsappReturnParams,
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
    // The badge reads the same server-derived setup state as the list ("Test mode
    // on" while Page-wide test mode is on, not "Ready"); the sentence under it says why.
    const helpKey = reason ? reasonHelpKey[reason] : null
    const tone = destination.setup.classification
    const datasetId = destination.details?.datasetId ?? null
    body = (
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          {helpKey ? (
            <p className="max-w-prose text-muted-foreground text-sm">
              {t(helpKey)}
            </p>
          ) : null}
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
        <ConnectionFacts destination={destination} />
        {datasetId ? (
          <div className="flex flex-col items-start gap-1">
            <Button
              nativeButton={false}
              render={
                <a
                  href={`https://business.facebook.com/events_manager2/list/dataset/${datasetId}`}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  <ExternalLinkIcon aria-hidden="true" />
                  {t("metaConversions.openEventManager")}
                </a>
              }
              size="sm"
              variant="outline"
            />
            <p className="text-muted-foreground text-xs">
              {t("metaConversions.help.delay")}
            </p>
          </div>
        ) : null}
        {reason === "reconnect" ? (
          <div>
            <DestinationConnectButton
              destination={destination}
              disabled={adminReason !== null}
              isReconnect
              whatsapp={whatsapp}
              whatsappReturnParams={whatsappReturnParams}
            />
          </div>
        ) : null}
        {adminReason === null ? (
          <div className="border-t pt-4">
            <DatasetOverrides
              destination={destination}
              onChanged={invalidate}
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
        <DisabledReasonHint reason={adminReason} />
        {/* Last and apart: the one destructive action. Still open to admins on an expired trial. */}
        <div className="flex flex-col items-start gap-1 border-t pt-4">
          <CapiDisconnectDialog
            appearance="quiet"
            disabled={cleanupReason !== null}
            disconnectAction={disconnectActions[channel]}
            featureLabel={`${t(channelKindLabelKey(channel))} · ${destination.name}`}
            integrationId={destination.integrationId}
            onDisconnected={() => {
              invalidate()
              onClose()
            }}
            workspaceId={workspaceId}
          />
          <DisabledReasonHint reason={cleanupReason} />
        </div>
      </div>
    )
  }

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {t("conversions.destinations.actions.edit")}
          </DialogTitle>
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
