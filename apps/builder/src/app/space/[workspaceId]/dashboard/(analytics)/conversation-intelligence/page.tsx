import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { IntelligenceReports } from "@/features/conversation-intelligence/components/reports"
import { hasWorkspacePermission } from "@/lib/auth/permission-routes"
import { getCurrentUserAndTargetWorkspace } from "@/lib/auth/utils"
export default async function ConversationIntelligencePage({
  params,
}: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }
  const access = await getCurrentUserAndTargetWorkspace(workspaceId)
  if (
    !(
      access &&
      hasWorkspacePermission(
        access.targetWorkspaceMember.permissions,
        "analytics",
      )
    )
  ) {
    return notFound()
  }
  return (
    <IntelligenceReports
      timezone={access.targetWorkspace.timezone}
      workspaceId={workspaceId}
    />
  )
}
