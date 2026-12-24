"use server"

import { webhookService } from "@chatbotx.io/business"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { webhooksActionClient } from "@/lib/safe-action"

export const resumeWebhookAction = webhooksActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .action(async ({ bindArgsParsedInputs: [workspaceId, id] }) => {
    await webhookService.resume({ workspaceId, id })
  })
