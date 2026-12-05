"use server"

import { accountApiTokenService } from "@chatbotx.io/business"
import { returnValidationErrors } from "next-safe-action"
import { authActionClient } from "@/lib/safe-action"
import { deleteAccountTokenRequest } from "../schema/action"

export const deleteAccountTokenAction = authActionClient
  .inputSchema(deleteAccountTokenRequest)
  .action(async ({ ctx, parsedInput }) => {
    // Scoped to the signed-in user: someone else's id is simply "gone".
    const deleted = await accountApiTokenService.deleteToken({
      userId: ctx.user.id,
      id: parsedInput.id,
    })
    if (!deleted) {
      return returnValidationErrors(deleteAccountTokenRequest, {
        _errors: ["Token no longer exists"],
      })
    }
  })
