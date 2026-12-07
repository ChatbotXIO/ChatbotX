"use server"

import { folderService } from "@chatbotx.io/business"
import {
  type BulkUpdateIdsRequest,
  bulkUpdateIdsRequest,
  type WorkspaceIdRequestParams,
  workspaceIdrequestParams,
} from "@/features/common/schema"
import type { PermissionsInput } from "@/lib/auth/permission-routes"
import { workspaceActionClient } from "@/lib/safe-action"
import { assertCanManageFoldersById } from "../lib/assert-folder-access"

export const deleteFolderAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(bulkUpdateIdsRequest)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId],
      ctx,
      parsedInput,
    }: {
      bindArgsParsedInputs: WorkspaceIdRequestParams
      parsedInput: BulkUpdateIdsRequest
      ctx: { workspaceMemberPermissions: PermissionsInput }
    }) => {
      await assertCanManageFoldersById({
        permissions: ctx.workspaceMemberPermissions,
        workspaceId,
        ids: parsedInput.ids,
      })
      await folderService.bulkDelete({ workspaceId, ids: parsedInput.ids })
    },
  )
