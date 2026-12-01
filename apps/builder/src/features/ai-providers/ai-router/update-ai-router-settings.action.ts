"use server"

import { aiPlatformCredentialService } from "@chatbotx.io/business"
import { credentialScopeSchema } from "@/features/platform-credentials/scope"
import { authActionClient } from "@/lib/safe-action"
import { rethrowLocalized } from "../errors"
import { resolveAiProviderScopedUserId } from "../resolve-ai-scope"
import {
  aiPlatformRouterProviderArgSchema,
  aiPlatformSettingsFormSchema,
} from "../schema"

export const updateAiRouterSettingsAction = authActionClient
  .bindArgsSchemas([credentialScopeSchema, aiPlatformRouterProviderArgSchema])
  .inputSchema(aiPlatformSettingsFormSchema)
  .action(
    async ({
      ctx,
      bindArgsParsedInputs: [scope, providerKind],
      parsedInput,
    }) => {
      const userId = await resolveAiProviderScopedUserId(
        ctx.user,
        scope,
        "save",
      )
      await aiPlatformCredentialService
        .saveRouter({
          providerKind,
          input: parsedInput,
          actor: { userId: ctx.user.id },
          userId,
        })
        .catch(rethrowLocalized)
    },
  )
