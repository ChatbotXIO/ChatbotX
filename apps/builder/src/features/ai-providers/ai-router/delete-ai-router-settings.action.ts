"use server"

import { aiPlatformCredentialService } from "@chatbotx.io/business"
import { credentialScopeSchema } from "@/features/platform-credentials/scope"
import { authActionClient } from "@/lib/safe-action"
import { rethrowLocalized } from "../errors"
import { resolveAiProviderScopedUserId } from "../resolve-ai-scope"
import { aiPlatformRouterProviderArgSchema } from "../schema"

export const deleteAiRouterSettingsAction = authActionClient
  .bindArgsSchemas([credentialScopeSchema, aiPlatformRouterProviderArgSchema])
  .action(async ({ ctx, bindArgsParsedInputs: [scope, providerKind] }) => {
    const userId = await resolveAiProviderScopedUserId(
      ctx.user,
      scope,
      "remove",
    )
    await aiPlatformCredentialService
      .removeRouter({ providerKind, actor: { userId: ctx.user.id }, userId })
      .catch(rethrowLocalized)
  })
