"use server"

import { zodBigintAsString } from "@chatbotx.io/utils"
import { workspaceActionClient } from "@/lib/safe-action"
import { updateMessengerMessageTemplate } from "../lib/message-template-operations"
import { updateMessengerMessageTemplateRequest } from "../schema/mutation"

export const updateMessengerMessageTemplateAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .schema(updateMessengerMessageTemplateRequest)
  .action(async (props) => {
    const {
      bindArgsParsedInputs: [workspaceId, templateId],
      parsedInput,
    } = props

    const updated = await updateMessengerMessageTemplate({
      workspaceId,
      id: templateId,
      request: parsedInput,
    })
    return { status: updated.status }
  })
