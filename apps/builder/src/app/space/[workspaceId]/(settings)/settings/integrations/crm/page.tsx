import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { LeadConnectorManage } from "@/features/integration-lead-connector/lead-connector-manage"
import {
  findLeadConnectorConnection,
  isLeadConnectorConfigured,
  type LeadConnectorLinkedStatus,
} from "@/features/integration-lead-connector/lib/load-lead-connector"
import { resolveLeadConnectorName } from "@/lib/workspace/resolve-lead-connector-name"

export default async function SettingIntegrationCrmPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  const [connection, isConfigured, name] = await Promise.all([
    findLeadConnectorConnection(workspaceId),
    isLeadConnectorConfigured(workspaceId),
    resolveLeadConnectorName(workspaceId),
  ])

  // Only what the row shows: the connection row and its auth stay on the server.
  return (
    <LeadConnectorManage
      connection={
        connection
          ? {
              status: connection.status as LeadConnectorLinkedStatus,
              accountName: connection.displayName,
            }
          : null
      }
      isConfigured={isConfigured}
      name={name}
      workspaceId={workspaceId}
    />
  )
}
