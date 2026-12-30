import { tiktokEventsService } from "@chatbotx.io/business"
import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { TiktokEventsSettings } from "@/features/tiktok-events/components/tiktok-events-settings"
import { getCurrentUserAndTargetWorkspace } from "@/lib/auth/utils"

const EVENTS_SHOWN = 50

export default async function SettingIntegrationTiktokEventsPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }
  const [connection, events, member] = await Promise.all([
    tiktokEventsService.getConnection(workspaceId),
    tiktokEventsService.listEvents({ workspaceId, limit: EVENTS_SHOWN }),
    getCurrentUserAndTargetWorkspace(workspaceId),
  ])
  return (
    <TiktokEventsSettings
      canManageOrders={!member?.isSupportSession}
      connection={connection}
      events={events.data}
      workspaceId={workspaceId}
    />
  )
}
