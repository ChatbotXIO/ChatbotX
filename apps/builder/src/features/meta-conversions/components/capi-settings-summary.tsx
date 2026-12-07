import { conversionsService } from "@chatbotx.io/business"
import type { CapiConnection } from "@chatbotx.io/business/meta-conversions/connection-state"
import type { MetaCapiChannel } from "@chatbotx.io/utils/meta-capi"
import type { ReactNode } from "react"
import { hasConversionsReadAccess } from "@/lib/auth/permission-routes"
import { getCurrentUserAndTargetWorkspace } from "@/lib/auth/utils"
import { getCapiStatus } from "../lib/capi-status"
import { CapiSettingsSummaryCard } from "./capi-settings-summary-card"

type CapiSettingsSummaryProps = {
  workspaceId: string
  channel: MetaCapiChannel
  integration: { id: string; inboxId: string }
  /** The stored connection, derived from the integration row (never from asking Meta). */
  connection: CapiConnection
  /** The account cannot use the Conversions API at all (Instagram Business Login). */
  unsupported?: boolean
  children?: ReactNode
}

/**
 * The integration Ads tab's body: the destination's state from the same
 * server-derived setup the Conversions pages show (read only when the member may
 * open Conversions), and the way to Conversions. Only plain fields reach the client.
 */
export async function CapiSettingsSummary({
  workspaceId,
  channel,
  integration,
  connection,
  unsupported = false,
  children,
}: CapiSettingsSummaryProps) {
  const access = await getCurrentUserAndTargetWorkspace(workspaceId)
  const canOpenConversions = access
    ? hasConversionsReadAccess(access.targetWorkspaceMember.permissions)
    : false
  const destination = canOpenConversions
    ? await conversionsService.getIntegrationDestination({
        workspaceId,
        channel,
        inboxId: integration.inboxId,
        integrationId: integration.id,
      })
    : null

  return (
    <CapiSettingsSummaryCard
      canOpenConversions={canOpenConversions}
      destinationKey={destination?.destinationKey ?? null}
      fallbackStatus={getCapiStatus({
        connection,
        supported: !unsupported,
      })}
      setup={destination?.setup ?? null}
    >
      {children}
    </CapiSettingsSummaryCard>
  )
}
