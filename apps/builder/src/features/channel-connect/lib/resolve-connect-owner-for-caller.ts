import { workspaceService } from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type { UserModel } from "@chatbotx.io/database/types"
import { resolveConnectOwnerId } from "./resolve-connect-owner"

/**
 * Owner of a channel connect from either caller: a workspace-token call (no
 * `user`) acts as the workspace owner; a signed-in user goes through the
 * access + quota gate of `resolveConnectOwnerId`.
 */
export async function resolveConnectOwnerIdForCaller(props: {
  workspaceId: string | undefined
  user: UserModel | null
}): Promise<string> {
  const { workspaceId, user } = props
  if (user) {
    return await resolveConnectOwnerId({ workspaceId, user })
  }
  if (!workspaceId) {
    throw new ChatbotXException("Workspace not found", "notFound", 404)
  }
  const workspace = await workspaceService.findOrFail({
    where: { id: workspaceId },
  })
  return workspace.ownerId
}
