"use server"
import { contactService } from "@chatbotx.io/business"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { workspaceActionClient } from "@/lib/safe-action"
import { translateEmailAndPhoneForbidden } from "../lib/translate-email-phone-forbidden"
import { requireContactPermissionScope } from "../permissions"
import { updateContactFieldRequest } from "../schema/action"

export const updateContactFieldAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .inputSchema(updateContactFieldRequest)
  .action(async ({ bindArgsParsedInputs: [workspaceId, id], parsedInput }) => {
    const accessScope = await requireContactPermissionScope(workspaceId)
    try {
      return await contactService.updateFieldsAndCustomFields(
        {
          workspaceId,
          id,
          accessScope,
          canViewEmailAndPhone: accessScope.canViewEmailAndPhone,
        },
        parsedInput,
        "operatorEntered",
      )
    } catch (error) {
      throw await translateEmailAndPhoneForbidden(error)
    }
  })
