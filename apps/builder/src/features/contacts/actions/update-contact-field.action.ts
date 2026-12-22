"use server"
import { contactService } from "@chatbotx.io/business"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { workspaceActionClient } from "@/lib/safe-action"
import { translateEmailAndPhoneForbidden } from "../lib/translate-email-phone-forbidden"
import {
  maskContactEmailAndPhone,
  requireContactPermissionScope,
} from "../permissions"
import { updateContactFieldRequest } from "../schema/action"
import { contactResource } from "../schema/resource"

export const updateContactFieldAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .inputSchema(updateContactFieldRequest)
  .action(async ({ bindArgsParsedInputs: [workspaceId, id], parsedInput }) => {
    const accessScope = await requireContactPermissionScope(workspaceId)
    try {
      const stored = await contactService.updateFieldsAndCustomFields(
        {
          workspaceId,
          id,
          accessScope,
          canViewEmailAndPhone: accessScope.canViewEmailAndPhone,
        },
        parsedInput,
        "operatorEntered",
      )
      // The contact as stored, so the inbox shows the name the database
      // computed, without the internal columns; an email or phone the member
      // may not see stays masked.
      const contact = contactResource.parse(stored)
      return {
        contact: accessScope.canViewEmailAndPhone
          ? contact
          : maskContactEmailAndPhone(contact),
      }
    } catch (error) {
      throw await translateEmailAndPhoneForbidden(error)
    }
  })
