"use server"

import type { UserModel, WorkspaceModel } from "@chatbotx.io/database/types"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { workspaceActionClient } from "@/lib/safe-action"
import { reconnectWhatsapp } from "./reconnect-core"

const reconnectWhatsappSchema = z.object({ code: z.string().trim().min(1) })

export const reconnectWhatsappAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .inputSchema(reconnectWhatsappSchema)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, integrationWhatsappId],
      ctx,
      parsedInput,
    }: {
      bindArgsParsedInputs: readonly [string, string]
      ctx: { workspace: WorkspaceModel; user: UserModel }
      parsedInput: z.infer<typeof reconnectWhatsappSchema>
    }) =>
      await reconnectWhatsapp({
        code: parsedInput.code,
        ctx,
        integrationWhatsappId,
        workspaceId,
      }),
  )
