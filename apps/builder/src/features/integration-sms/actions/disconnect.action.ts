"use server"

import {
  type WorkspaceIdAndIdRequestParams,
  workspaceIdAndIdRequestParams,
} from "@/features/common/schema"
import { workspaceActionClientAllowExpired } from "@/lib/safe-action"
import { disconnectSmsChannel } from "../lib/connect-twilio-sms"

/** Same function as the public `smsChannels.disconnect` procedure. */
export const disconnectSmsAction = workspaceActionClientAllowExpired
  .bindArgsSchemas(workspaceIdAndIdRequestParams)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, id],
      ctx,
    }: {
      bindArgsParsedInputs: WorkspaceIdAndIdRequestParams
      ctx: { user: { id: string } }
    }) => {
      await disconnectSmsChannel({ workspaceId, id, user: ctx.user })
    },
  )
