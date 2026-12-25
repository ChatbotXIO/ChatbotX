import type { MessengerAuthValue } from "@chatbotx.io/integration-messenger"
import { notFound } from "next/navigation"
import { ChannelHealthPanel } from "@/features/inboxes/components/channel-health/channel-health-panel"
import { MessengerOwnAppWebhook } from "@/features/integration-messenger/components/messenger-own-app-webhook"
import { findIntegrationMessenger } from "@/features/integration-messenger/queries"
import { withWorkspaceIdAndIdSchema } from "@/features/workspaces/schema/resource"

export default async function MessengerHealthPage(props: {
  params: Promise<{ workspaceId: string; id: string }>
}) {
  const { data } = withWorkspaceIdAndIdSchema.safeParse(await props.params)
  if (!data) {
    return notFound()
  }
  const integration = await findIntegrationMessenger(data)

  return (
    <div className="space-y-6 py-4">
      <ChannelHealthPanel
        inboxId={integration.inboxId}
        workspaceId={data.workspaceId}
      />
      <MessengerOwnAppWebhook
        appId={(integration.auth as MessengerAuthValue).clientId}
        workspaceId={data.workspaceId}
      />
    </div>
  )
}
