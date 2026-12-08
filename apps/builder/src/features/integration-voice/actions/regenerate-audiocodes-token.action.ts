"use server"

import { z } from "zod"
import { workspaceActionClient } from "@/lib/safe-action"
import { regenerateAudioCodesToken } from "../lib/connect-audiocodes"

/** Same function as the public `voiceChannels.regenerateAudioCodesToken` procedure. */
export const regenerateAudioCodesTokenAction = workspaceActionClient
  .bindArgsSchemas([z.string()])
  .action(async ({ bindArgsParsedInputs: [workspaceId], ctx }) =>
    regenerateAudioCodesToken({ workspaceId, user: ctx.user }),
  )
