"use server"

import { accountApiTokenService } from "@chatbotx.io/business"
import { generateAccountToken } from "@chatbotx.io/business/workspace-api-token/credentials"
import { authActionClient } from "@/lib/safe-action"
import { createAccountTokenRequest } from "../schema/action"

export const createAccountTokenAction = authActionClient
  .inputSchema(createAccountTokenRequest)
  .action(async ({ ctx, parsedInput }) => {
    const { token, tokenHash, tokenPrefix } = await generateAccountToken()
    await accountApiTokenService.createToken({
      userId: ctx.user.id,
      name: parsedInput.name,
      permission: parsedInput.permission,
      scopes: parsedInput.scopes,
      tokenHash,
      tokenPrefix,
    })
    // Plaintext exists only in this return value — never persisted.
    return { token }
  })
