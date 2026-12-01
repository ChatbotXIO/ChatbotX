import { workspaceService } from "@chatbotx.io/business"
import type { UserModel } from "@chatbotx.io/database/types"
import { resolveConnectOwnerId } from "@/features/channel-connect/lib/resolve-connect-owner"

/**
 * A workspace-token call (no `user`) acts as the workspace owner; a signed-in
 * user goes through the shared access + quota gate.
 */
export const resolveOwnerId = async (props: {
  workspaceId: string
  user: UserModel | null
}): Promise<string> => {
  const { workspaceId, user } = props
  if (user) {
    return await resolveConnectOwnerId({ workspaceId, user })
  }
  const workspace = await workspaceService.findOrFail({
    where: { id: workspaceId },
  })
  return workspace.ownerId
}
