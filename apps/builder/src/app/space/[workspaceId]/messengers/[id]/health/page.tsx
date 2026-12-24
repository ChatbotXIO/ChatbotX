import { notFound } from "next/navigation"
import { ChannelHealthPanel } from "@/features/inboxes/components/channel-health/channel-health-panel"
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
    <div className="py-4">
      <ChannelHealthPanel
        inboxId={integration.inboxId}
        workspaceId={data.workspaceId}
      />
    </div>
  )
}
