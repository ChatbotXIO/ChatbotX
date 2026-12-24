import { notFound } from "next/navigation"
import { ChannelHealthPanel } from "@/features/inboxes/components/channel-health/channel-health-panel"
import { findIntegrationInstagram } from "@/features/integration-instagram/queries"
import { withWorkspaceIdAndIdSchema } from "@/features/workspaces/schema/resource"

export default async function InstagramHealthPage(props: {
  params: Promise<{ workspaceId: string; id: string }>
}) {
  const { data } = withWorkspaceIdAndIdSchema.safeParse(await props.params)
  if (!data) {
    return notFound()
  }
  const integration = await findIntegrationInstagram(data)

  return (
    <div className="py-4">
      <ChannelHealthPanel
        inboxId={integration.inboxId}
        workspaceId={data.workspaceId}
      />
    </div>
  )
}
