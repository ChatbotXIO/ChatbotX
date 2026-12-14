"use server"

import { tiktokEventsService } from "@chatbotx.io/business"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import {
  workspaceActionClient,
  workspaceActionClientAllowExpired,
} from "@/lib/safe-action"
import {
  connectTiktokEventsRequest,
  sendTiktokTestEventRequest,
  updateTiktokEventsRequest,
} from "../schema/public"

/**
 * The TikTok Events settings page. Each action calls the same service method
 * as its `tiktokEvents.*` public procedure; changing the connection is for a
 * workspace super admin.
 */
export const connectTiktokEventsAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(connectTiktokEventsRequest)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) => {
    await assertWorkspaceSuperAdmin(workspaceId)
    return await tiktokEventsService.connect({
      ...parsedInput,
      workspaceId,
      userId: ctx.user.id,
    })
  })

export const updateTiktokEventsAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(updateTiktokEventsRequest)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput }) => {
    await assertWorkspaceSuperAdmin(workspaceId)
    return await tiktokEventsService.update({ ...parsedInput, workspaceId })
  })

/** Still allowed once the trial expired (invariant 14): an expired workspace must be able to disconnect. */
export const disconnectTiktokEventsAction = workspaceActionClientAllowExpired
  .bindArgsSchemas(workspaceIdrequestParams)
  .action(async ({ bindArgsParsedInputs: [workspaceId] }) => {
    await assertWorkspaceSuperAdmin(workspaceId)
    return await tiktokEventsService.disconnect(workspaceId)
  })

export const sendTiktokTestEventAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(sendTiktokTestEventRequest)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput }) => {
    await assertWorkspaceSuperAdmin(workspaceId)
    return await tiktokEventsService.sendTestEvent({
      ...parsedInput,
      workspaceId,
    })
  })
