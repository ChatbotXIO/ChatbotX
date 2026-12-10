"use server"

import { integrationSeedanceService } from "@chatbotx.io/business"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { hasWorkspacePermission } from "@/lib/auth/permission-routes"
import { workspaceActionClient } from "@/lib/safe-action"
import { seedanceSettingsSchema } from "../schema/request"

export const updateSeedanceSettingsAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(seedanceSettingsSchema)
  .action(async ({ bindArgsParsedInputs: [workspaceId], ctx, parsedInput }) => {
    // The settings layout gates the page with superAdmin; the action must too,
    // or any member could change what every AI video is charged at.
    if (!hasWorkspacePermission(ctx.workspaceMemberPermissions, "superAdmin")) {
      throw new Error(
        "You need to be a super admin to change the video settings",
      )
    }
    await integrationSeedanceService.updateSettings({
      ...parsedInput,
      workspaceId,
    })
  })
