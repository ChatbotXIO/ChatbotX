"use server"

import { folderService } from "@chatbotx.io/business"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { workspaceActionClient } from "@/lib/safe-action"
import { assertCanManageFolderType } from "../lib/assert-folder-access"
import { changeFolderRequest } from "../schema/action"

export const changeFolderAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(changeFolderRequest)
  .action(async ({ bindArgsParsedInputs, ctx, parsedInput }) => {
    const [workspaceId] = bindArgsParsedInputs
    await assertCanManageFolderType(
      ctx.workspaceMemberPermissions,
      parsedInput.folderType,
    )

    await folderService.changeFolder({
      workspaceId,
      folderType: parsedInput.folderType,
      modelIds: parsedInput.modelIds,
      newFolderId: parsedInput.newFolderId,
    })
  })
