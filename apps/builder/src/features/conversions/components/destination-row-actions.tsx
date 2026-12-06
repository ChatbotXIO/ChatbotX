"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import type { ConversionSetupStepKey } from "@chatbotx.io/business/conversions/setup-vocabulary"
import {
  classifyingReason,
  hasConnection,
  isMetaSetup,
} from "@chatbotx.io/business/conversions/setup-vocabulary"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import {
  ExternalLinkIcon,
  HistoryIcon,
  ListPlusIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlayIcon,
  PlugIcon,
  SendIcon,
  UnplugIcon,
} from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { type ReactNode, useId, useState } from "react"
import { CapiDisconnectDialog } from "@/features/meta-conversions/components/capi-disconnect-dialog"
import { useWorkspaceId } from "@/hooks/routing"
import {
  type DisabledReason,
  disabledReasonFor,
  disabledReasonKey,
} from "../lib/access"
import { disconnectActions } from "../lib/capi-channel-actions"
import { channelKindLabelKey } from "../lib/event-display"
import { conversionsEventsPath } from "../lib/event-filters"
import { useConversionsAccess } from "./conversions-access-provider"

type DestinationRowActionsProps = {
  item: ConversionDestinationItem
  /** Opens the setup wizard at a step; null opens it at the first unfinished one. */
  onOpenWizard: (
    destinationKey: string,
    step: ConversionSetupStepKey | null,
  ) => void
  onEdit: (destinationKey: string) => void
  onSendEvent: (destinationKey: string) => void
  onChanged: () => void
}

/** A menu item's label with, under it, why it is disabled (a tooltip is invisible on touch screens). */
function ItemLabel({
  children,
  reason,
}: {
  children: ReactNode
  reason: DisabledReason | null
}) {
  const t = useTranslations()
  return (
    <span className="flex min-w-0 flex-col">
      <span className="flex items-center gap-2">{children}</span>
      {reason ? (
        <span className="text-muted-foreground text-xs">
          {t(disabledReasonKey[reason])}
        </span>
      ) : null}
    </span>
  )
}

/**
 * The Actions cell of a destination row: for a destination that is not connected, a
 * compact Connect button (the wizard explains and runs the confirmation) beside a
 * "⋯" menu; every other action lives in that menu. A row with nothing to do (an
 * unavailable destination) renders nothing.
 */
export function DestinationRowActions({
  item,
  onOpenWizard,
  onEdit,
  onSendEvent,
  onChanged,
}: DestinationRowActionsProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const [disconnecting, setDisconnecting] = useState(false)
  const adminReasonId = useId()
  const writeReason = disabledReasonFor(access, "write")
  const adminReason = disabledReasonFor(access, "admin")
  const cleanupReason = disabledReasonFor(access, "cleanup")

  const key = item.destinationKey
  const isGoogle = item.platform === "google"
  const isConnected = !isGoogle && hasConnection(item.setup)
  const isConnectFailed = classifyingReason(item.setup) === "connectFailed"
  const canConnect =
    !(isGoogle || isConnected) &&
    (item.setup.classification === "notConnected" || isConnectFailed)
  const isSetupUnfinished = isMetaSetup(item.setup) && item.setup.stage !== null

  if (!(isGoogle || isConnected || canConnect)) {
    return null
  }

  return (
    <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
      {canConnect ? (
        // The wrapper carries the tooltip (a disabled button swallows hover) and the
        // reason is also read to assistive technology; the menu item shows it as text.
        <span
          className="max-sm:hidden"
          title={adminReason ? t(disabledReasonKey[adminReason]) : undefined}
        >
          <Button
            aria-describedby={adminReason ? adminReasonId : undefined}
            disabled={adminReason !== null}
            onClick={() => onOpenWizard(key, "connect")}
            size="sm"
            type="button"
            variant="secondary"
          >
            {t(isConnectFailed ? "actions.retry" : "actions.connect")}
          </Button>
          {adminReason ? (
            <span className="sr-only" id={adminReasonId}>
              {t(disabledReasonKey[adminReason])}
            </span>
          ) : null}
        </span>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button size="icon" type="button" variant="ghost">
              <MoreHorizontalIcon className="size-4" />
              <span className="sr-only">
                {t("conversions.destinations.actions.menu", {
                  name: item.name,
                })}
              </span>
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="min-w-56">
          {isGoogle ? (
            <DropdownMenuItem
              render={
                <Link
                  href={`/space/${workspaceId}/settings/integrations/google-ads`}
                />
              }
            >
              <ExternalLinkIcon />
              {t("conversions.destinations.openGoogleSettings")}
            </DropdownMenuItem>
          ) : null}
          {isGoogle || isConnected ? (
            <DropdownMenuItem
              render={
                <Link
                  href={conversionsEventsPath(workspaceId, {
                    destinations: [key],
                  })}
                />
              }
            >
              <HistoryIcon />
              {t("conversions.events.viewAll")}
            </DropdownMenuItem>
          ) : null}
          {canConnect ? (
            <DropdownMenuItem
              disabled={adminReason !== null}
              onClick={() => onOpenWizard(key, "connect")}
            >
              <PlugIcon />
              <ItemLabel reason={adminReason}>
                {t(isConnectFailed ? "actions.retry" : "actions.connect")}
              </ItemLabel>
            </DropdownMenuItem>
          ) : null}
          {isConnected ? (
            <>
              <DropdownMenuItem onClick={() => onEdit(key)}>
                <PencilIcon />
                {t("conversions.destinations.actions.edit")}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={writeReason !== null}
                onClick={() => onSendEvent(key)}
              >
                <SendIcon />
                <ItemLabel reason={writeReason}>
                  {t("conversions.events.sendEvent")}
                </ItemLabel>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={writeReason !== null}
                onClick={() => onOpenWizard(key, "whenToSend")}
              >
                <ListPlusIcon />
                <ItemLabel reason={writeReason}>
                  {t("conversions.destinations.actions.addRule")}
                </ItemLabel>
              </DropdownMenuItem>
              {isSetupUnfinished ? (
                <DropdownMenuItem onClick={() => onOpenWizard(key, null)}>
                  <PlayIcon />
                  {t("conversions.destinations.actions.continueSetup")}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={cleanupReason !== null}
                onClick={() => setDisconnecting(true)}
                variant="destructive"
              >
                <UnplugIcon />
                <ItemLabel reason={cleanupReason}>
                  {t("actions.disconnect")}
                </ItemLabel>
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {disconnecting && item.channel ? (
        <CapiDisconnectDialog
          controlled={{ open: true, onOpenChange: setDisconnecting }}
          disconnectAction={disconnectActions[item.channel]}
          featureLabel={`${t(channelKindLabelKey(item.channel))} · ${item.name}`}
          integrationId={item.integrationId}
          onDisconnected={onChanged}
          workspaceId={workspaceId}
        />
      ) : null}
    </div>
  )
}
