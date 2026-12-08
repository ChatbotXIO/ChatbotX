import { resolveIntegrationCapiConnection } from "@chatbotx.io/business/meta-conversions/connection-state"
import { notFound } from "next/navigation"
import { findIntegrationMessenger } from "@/features/integration-messenger/queries"
import { CapiSettingsSummary } from "@/features/meta-conversions/components/capi-settings-summary"
import { withWorkspaceIdAndIdSchema } from "@/features/workspaces/schema/resource"

export default async function MessengerAdsPage(props: {
  params: Promise<{ workspaceId: string; id: string }>
}) {
  const { data } = withWorkspaceIdAndIdSchema.safeParse(await props.params)
  if (!data) {
    return notFound()
  }

  const integrationMessenger = await findIntegrationMessenger({
    workspaceId: data.workspaceId,
    id: data.id,
  })

  // The connection comes from what the integration stores — never from asking
  // Meta — and only plain fields reach the client: the encrypted token stays here.
  return (
    <CapiSettingsSummary
      channel="messenger"
      connection={resolveIntegrationCapiConnection(
        "messenger",
        integrationMessenger,
      )}
      integration={{
        id: integrationMessenger.id,
        inboxId: integrationMessenger.inboxId,
      }}
      workspaceId={data.workspaceId}
    />
  )
}
