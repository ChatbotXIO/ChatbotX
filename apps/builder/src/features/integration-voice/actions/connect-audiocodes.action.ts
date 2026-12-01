"use server"

import { z } from "zod"
import { workspaceActionClient } from "@/lib/safe-action"
import { connectAudioCodes } from "../lib/connect-audiocodes"
import { connectAudioCodesRequest } from "../schema/request"

/** Same function as the public `voiceChannels.connectAudioCodes` procedure. */
export const connectAudioCodesAction = workspaceActionClient
  .bindArgsSchemas([z.string()])
  .inputSchema(connectAudioCodesRequest)
  .action(async ({ parsedInput, bindArgsParsedInputs: [workspaceId], ctx }) =>
    connectAudioCodes({
      workspaceId,
      user: ctx.user,
      phoneNumbers: parsedInput.phoneNumbers,
    }),
  )
