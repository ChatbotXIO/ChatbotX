"use server"

import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { workspaceActionClient } from "@/lib/safe-action"
import { connectWhatsappCapi } from "./connect-capi-core"

const connectWhatsappCapiSchema = z.object({ code: z.string().trim().min(1) })

export const connectWhatsappCapiAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .inputSchema(connectWhatsappCapiSchema)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, integrationId],
      ctx,
      parsedInput,
    }) =>
      connectWhatsappCapi({
        workspaceId,
        integrationId,
        code: parsedInput.code,
        ctx,
      }),
  )
