"use server"

import { integrationElevenLabsService } from "@chatbotx.io/business"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { hasWorkspacePermission } from "@/lib/auth/permission-routes"
import { workspaceActionClient } from "@/lib/safe-action"
import { elevenLabsSettingsSchema } from "../schema/request"

export const updateElevenLabsSettingsAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(elevenLabsSettingsSchema)
  .action(async ({ bindArgsParsedInputs: [workspaceId], ctx, parsedInput }) => {
    // The settings layout gates the page with superAdmin; the action must too,
    // or any member could change what every voice-over is charged at.
    if (!hasWorkspacePermission(ctx.workspaceMemberPermissions, "superAdmin")) {
      throw new Error(
        "You need to be a super admin to change the voice settings",
      )
    }
    await integrationElevenLabsService.updateSettings({
      ...parsedInput,
      workspaceId,
    })
  })
