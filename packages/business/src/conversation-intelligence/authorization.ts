import { conversationIntelligenceRepository as repository } from "@chatbotx.io/database/repositories"
import type { ConversationEpisodeModel } from "@chatbotx.io/database/types"
import { conversationMemberScope } from "../conversation/member-scope"
import { conversationService } from "../conversation/service"
import { userService } from "../user/service"
import { workspaceService } from "../workspace/service"
import { isWorkspaceAdminMember } from "../workspace-member/predicates"
import { workspaceMemberService } from "../workspace-member/service"
import { resolveWorkspaceAccess } from "../workspace-support-access/resolve-access"

const ID = /^\d+$/
/** Revalidate a manual accelerator at claim and commit; automatic idle remains authoritative. */
export async function manualIntelligenceAuthorized(
  episode: ConversationEpisodeModel,
) {
  const [kind, id] = episode.manualRequest?.actor.split(":") ?? []
  if (!(id && ID.test(id))) {
    return false
  }
  if (kind === "token") {
    const token = await repository.manualToken(episode.workspaceId, id)
    return (
      token?.permission === "full" &&
      (!token.scopes || token.scopes.includes("inbox"))
    )
  }
  if (kind === "account") {
    const token = await repository.manualAccountToken(id)
    const workspace = await workspaceService.findForAuth({
      id: episode.workspaceId,
    })
    return (
      !!token &&
      token.permission === "full" &&
      (!token.expiresAt || token.expiresAt > new Date()) &&
      token.userId === workspace?.ownerId &&
      token.scopes.includes("workspace_data")
    )
  }
  if (kind !== "member") {
    return false
  }
  const user = await userService.findNameAndEmail(id)
  if (!user?.email) {
    return false
  }
  const realMember = await workspaceMemberService.findMembership({
    workspaceId: episode.workspaceId,
    userId: id,
  })
  const access = await resolveWorkspaceAccess({
    workspaceId: episode.workspaceId,
    user: { id, email: user.email },
    realMember,
  })
  if (!(access && isWorkspaceAdminMember(access.member))) {
    return false
  }
  const scope = await conversationMemberScope.resolve({
    workspaceId: episode.workspaceId,
    userId: id,
    permissions: access.member.permissions,
  })
  const conversation = await conversationService.findBy({
    where: { id: episode.conversationId, workspaceId: episode.workspaceId },
  })
  return !!conversation && conversationMemberScope.allows(scope, conversation)
}
