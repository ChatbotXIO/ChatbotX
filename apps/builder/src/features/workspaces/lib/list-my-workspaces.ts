import { workspaceMemberService } from "@chatbotx.io/business"

/**
 * The workspaces `userId` is a member of, across every tenant. Shared by the
 * session `/rpc` procedure and the mobile `/v1/me/workspaces` operations. Each
 * caller filters by request host itself: the session one always, the mobile ones
 * only on a white-label domain.
 */
export const listMyWorkspaces = async (userId: string) => {
  const members = await workspaceMemberService.listByUserId({ userId })
  return { workspaces: members.map((member) => member.workspace) }
}
