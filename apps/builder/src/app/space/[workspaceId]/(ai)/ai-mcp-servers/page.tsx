import { Suspense } from "react"
import { AITab } from "@/features/ai-hub/ai-hub-breadcrumb"
import { AIMcpServersTable } from "@/features/ai-mcp-servers/ai-mcp-servers-table"
import { listAIMcpServers } from "@/features/ai-mcp-servers/queries"
import { resolveGuardedWorkspaceId } from "@/lib/auth/require-workspace-permission"

type AIMcpServersPageProps = {
  params: Promise<{ workspaceId: string }>
}

export default async function AIMcpServersPage({
  params,
}: AIMcpServersPageProps) {
  const workspaceId = await resolveGuardedWorkspaceId(params, "flows")

  const promises = Promise.all([
    listAIMcpServers({
      workspaceId,
    }),
  ])

  return (
    <div className="space-y-6">
      <AITab />
      <Suspense>
        <AIMcpServersTable promises={promises} workspaceId={workspaceId} />
      </Suspense>
    </div>
  )
}
