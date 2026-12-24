import {
  customFieldService,
  flowService,
  inboxTeamService,
  tagService,
  workspaceMemberService,
  workspaceService,
} from "@chatbotx.io/business"
import { aiPlatformWorkspaceService } from "@chatbotx.io/business/ai-platform"
import { isWorkspaceAdminMember } from "@chatbotx.io/business/workspace-member/predicates"
import type { SearchParams } from "nuqs/server"
import { Suspense } from "react"
import { AIAgentsTable } from "@/features/ai-agents/ai-agent-table"
import { loadAllActionOptions } from "@/features/ai-agents/lib/load-action-options"
import { listAIAgents } from "@/features/ai-agents/queries"
import { listAIAgentsRequest } from "@/features/ai-agents/schema/query"
import { AITab } from "@/features/ai-hub/ai-hub-breadcrumb"
import { listIntegrationOpenaiCompatible } from "@/features/integration-openai-compatible/queries"
import { resolveGuardedWorkspaceId } from "@/lib/auth/require-workspace-permission"

type AIAgentsPageProps = {
  params: Promise<{ workspaceId: string }>
  searchParams: Promise<SearchParams>
}

export default async function AIAgentsPage(props: AIAgentsPageProps) {
  const workspaceId = await resolveGuardedWorkspaceId(props.params, "flows")

  const searchParams = await props.searchParams

  const aiAgentPromises = Promise.all([
    listAIAgents({
      workspaceId,
      ...listAIAgentsRequest.parse(searchParams),
    }),
    listIntegrationOpenaiCompatible({ workspaceId }),
    aiPlatformWorkspaceService.getStatus({ workspaceId }),
    workspaceService
      .findById({ id: workspaceId })
      .then(({ smartResponseDelaySeconds }) => ({ smartResponseDelaySeconds })),
    Promise.all([
      flowService.listPublishedOptions({ workspaceId }),
      tagService.listActive({ workspaceId }),
      loadAllActionOptions((page) =>
        customFieldService.list({ workspaceId, page, perPage: 100 }),
      ),
      workspaceMemberService.listByWorkspaceId({ workspaceId }),
      inboxTeamService.listByWorkspace({ workspaceId }),
    ]).then(([flows, tags, customFields, members, inboxTeams]) => ({
      flows: flows.map((flow) => ({ label: flow.name, value: flow.id })),
      tags: tags.map((tag) => ({ label: tag.name, value: tag.id })),
      customFields: customFields.map((field) => ({
        label: field.name,
        type: field.type,
        value: field.id,
      })),
      admins: members.filter(isWorkspaceAdminMember).map((member) => ({
        label: member.user.name ?? member.user.email,
        value: member.userId,
      })),
      inboxTeams: inboxTeams.map((team) => ({
        label: team.name,
        value: team.id,
      })),
    })),
  ])

  return (
    <div className="space-y-6">
      <AITab />

      <Suspense>
        <AIAgentsTable promises={aiAgentPromises} workspaceId={workspaceId} />
      </Suspense>
    </div>
  )
}
