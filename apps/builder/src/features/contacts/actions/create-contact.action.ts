"use server"
import { contactService } from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { returnValidationErrors } from "next-safe-action"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { workspaceActionClient } from "@/lib/safe-action"
import { translateEmailAndPhoneForbidden } from "../lib/translate-email-phone-forbidden"
import { canViewContactEmailAndPhone } from "../permissions"
import { createContactRequest } from "../schema/action"
import { contactResource } from "../schema/resource"

export const createContactAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(createContactRequest)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) => {
    const canViewEmailAndPhone = canViewContactEmailAndPhone(
      ctx.workspaceMemberPermissions,
    )
    try {
      const { fullName, ...fields } = parsedInput
      const { contact } = await contactService.createWithInbox({
        workspaceId,
        input: { ...fields, displayName: fullName || undefined },
        canViewEmailAndPhone,
      })
      return contactResource.parse(contact)
    } catch (error) {
      if (
        error instanceof ChatbotXException &&
        error.code === "validation" &&
        error.field
      ) {
        // No phone input without the permission: show the error on the BSUID.
        const field =
          !canViewEmailAndPhone && error.field === "phoneNumber"
            ? "sourceUserId"
            : error.field
        returnValidationErrors(createContactRequest, {
          _errors: ["Validation Exception"],
          [field]: { _errors: [error.message] },
        })
      }
      throw await translateEmailAndPhoneForbidden(error)
    }
  })
