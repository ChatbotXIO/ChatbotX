import { ORPCError } from "@orpc/server"
import { hasFolderTypeAccess } from "@/lib/auth/permission-routes"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { listFolders } from "../queries"
import { listFoldersRequest, listFoldersResponse } from "../schema/resource"

export const foldersAuthenticatedAPI = {
  listFoldersAuthenticatedAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/folders",
      summary: "List folders",
      tags: ["Folders"],
    })
    .input(listFoldersRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(listFoldersResponse)
    .handler(async ({ context, input }) => {
      // Trigger and webhook folders follow their section's permission key.
      if (
        !hasFolderTypeAccess(
          context.workspaceMember.permissions,
          input.folderType,
        )
      ) {
        throw new ORPCError("FORBIDDEN", {
          message: "You do not have permission to perform this action",
        })
      }
      return await listFolders({
        ...input,
        folderId: input.folderId ?? null,
      })
    }),
}
