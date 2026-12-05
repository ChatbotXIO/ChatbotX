"use server"

import {
  type WorkspaceIdAndIdRequestParams,
  workspaceIdAndIdRequestParams,
} from "@/features/common/schema"
import { workspaceActionClientAllowExpired } from "@/lib/safe-action"
import { disconnectVoiceChannel } from "../lib/connect-twilio"

/** Same function as the public `voiceChannels.disconnect` procedure. */
export const disconnectVoiceAction = workspaceActionClientAllowExpired
  .bindArgsSchemas(workspaceIdAndIdRequestParams)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, id],
      ctx,
    }: {
      bindArgsParsedInputs: WorkspaceIdAndIdRequestParams
      ctx: { user: { id: string } }
    }) => {
      await disconnectVoiceChannel({ workspaceId, id, user: ctx.user })
    },
  )
