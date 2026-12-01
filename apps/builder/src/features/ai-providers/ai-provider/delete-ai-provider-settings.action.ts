"use server"

import { aiPlatformCredentialService } from "@chatbotx.io/business"
import { credentialScopeSchema } from "@/features/platform-credentials/scope"
import { authActionClient } from "@/lib/safe-action"
import { rethrowLocalized } from "../errors"
import { resolveAiProviderScopedUserId } from "../resolve-ai-scope"
import { aiPlatformAgentProviderArgSchema } from "../schema"

export const deleteAiProviderSettingsAction = authActionClient
  .bindArgsSchemas([credentialScopeSchema, aiPlatformAgentProviderArgSchema])
  .action(async ({ ctx, bindArgsParsedInputs: [scope, provider] }) => {
    const userId = await resolveAiProviderScopedUserId(
      ctx.user,
      scope,
      "remove",
    )
    await aiPlatformCredentialService
      .removeProvider({ provider, actor: { userId: ctx.user.id }, userId })
      .catch(rethrowLocalized)
  })
