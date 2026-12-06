"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { ExternalLinkIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { disconnectMessengerCapiAction } from "@/features/integration-messenger/actions/disconnect-capi.action"
import { CapiDisconnectDialog } from "./capi-disconnect-dialog"

type CapiConnectedCardProps = {
  workspaceId: string
  integrationId: string
  datasetId: string | null
  // Messenger/Instagram/WhatsApp disconnect actions share one signature; the
  // Messenger action type stands in as the shared contract for every tab.
  disconnectAction: typeof disconnectMessengerCapiAction
  /** Runs after a successful disconnect, for callers that read the state through a query. */
  onDisconnected?: () => void
  /** Disables Disconnect; the caller says why next to the card. */
  disconnectDisabled?: boolean
}

export function CapiConnectedCard({
  workspaceId,
  integrationId,
  datasetId,
  disconnectAction,
  onDisconnected,
  disconnectDisabled = false,
}: CapiConnectedCardProps) {
  const t = useTranslations()

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-md border bg-muted/30 p-4">
        <div>
          <div className="text-muted-foreground text-sm">
            {t("metaConversions.datasetId")}
          </div>
          <div className="mt-1 break-all font-mono text-sm">
            {datasetId ?? t("messages.none")}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <CapiDisconnectDialog
          disabled={disconnectDisabled}
          disconnectAction={disconnectAction}
          featureLabel={t("metaConversions.status.title")}
          integrationId={integrationId}
          onDisconnected={onDisconnected}
          workspaceId={workspaceId}
        />
        {datasetId ? (
          <Button
            nativeButton={false}
            render={
              <a
                href={`https://business.facebook.com/events_manager2/list/dataset/${datasetId}`}
                rel="noopener noreferrer"
                target="_blank"
              >
                <ExternalLinkIcon className="size-4" />
                {t("metaConversions.openEventManager")}
              </a>
            }
            variant="secondary"
          />
        ) : null}
      </div>
      <p className="text-muted-foreground text-xs">
        {t("metaConversions.help.delay")}
      </p>
    </div>
  )
}
