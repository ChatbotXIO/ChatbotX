"use server"

import { folderService } from "@chatbotx.io/business"
import {
  type WorkspaceIdRequestParams,
  workspaceIdrequestParams,
} from "@/features/common/schema"
import {
  type CreateFolderSchema,
  createFolderSchema,
} from "@/features/folders/schema/action"
import type { PermissionsInput } from "@/lib/auth/permission-routes"
import { workspaceActionClient } from "@/lib/safe-action"
import { assertCanManageFolderType } from "../lib/assert-folder-access"

export const createFolderAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(createFolderSchema)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId],
      ctx,
      parsedInput,
    }: {
      bindArgsParsedInputs: WorkspaceIdRequestParams
      parsedInput: CreateFolderSchema
      ctx: { workspaceMemberPermissions: PermissionsInput }
    }) => {
      await assertCanManageFolderType(
        ctx.workspaceMemberPermissions,
        parsedInput.folderType,
      )
      await folderService.create({ workspaceId, data: parsedInput })
    },
  )
