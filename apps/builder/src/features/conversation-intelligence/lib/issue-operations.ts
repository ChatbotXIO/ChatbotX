import { customerIssueService } from "@chatbotx.io/business"
import type { IssueCommand } from "@chatbotx.io/database/partials"
import { conversationScopeForCaller } from "@/lib/public-api/member-scope"
import {
  type IntelligenceCaller,
  intelligenceCapabilities,
  manualActor,
} from "./operations"

async function scope(caller: IntelligenceCaller, id: string) {
  return {
    workspaceId: caller.workspace.id,
    conversationId: id,
    scope: await conversationScopeForCaller(caller),
  }
}
export async function listIssues(
  caller: IntelligenceCaller,
  input: {
    id: string
    before?: string
    commitmentsBefore?: string
    sort?: "priority"
    section?: "all" | "issues" | "commitments"
  },
) {
  return customerIssueService.list({
    ...(await scope(caller, input.id)),
    before: input.before,
    commitmentsBefore: input.commitmentsBefore,
    section: input.section,
    sort: input.sort,
  })
}
export async function getIssue(
  caller: IntelligenceCaller,
  input: { id: string; issueId: string },
) {
  return customerIssueService.get({
    ...(await scope(caller, input.id)),
    issueId: input.issueId,
  })
}
export async function listIssueEvents(
  caller: IntelligenceCaller,
  input: { id: string; issueId: string; before?: string },
) {
  return customerIssueService.events({
    ...(await scope(caller, input.id)),
    issueId: input.issueId,
    before: input.before,
  })
}
export async function commandIssue(
  caller: IntelligenceCaller,
  input: IssueCommand & { id: string },
) {
  const { id, ...command } = input
  return customerIssueService.command(
    {
      ...(await scope(caller, id)),
      ...intelligenceCapabilities(caller),
      actor: manualActor(caller),
    },
    command,
  )
}
