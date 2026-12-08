"use server"

import { folderService } from "@chatbotx.io/business"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { editFolderSchema } from "@/features/folders/schema/action"
import { workspaceActionClient } from "@/lib/safe-action"
import { assertCanManageFoldersById } from "../lib/assert-folder-access"

export const editFolderAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .inputSchema(editFolderSchema)
  .action(async (props) => {
    const {
      bindArgsParsedInputs: [workspaceId, id],
      ctx,
      parsedInput,
    } = props

    await assertCanManageFoldersById({
      permissions: ctx.workspaceMemberPermissions,
      workspaceId,
      ids: [id],
    })

    await folderService.update({
      workspaceId,
      id,
      data: parsedInput,
    })
  })
