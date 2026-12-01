"use server"

import { aiPlatformCredentialService } from "@chatbotx.io/business"
import { credentialScopeSchema } from "@/features/platform-credentials/scope"
import { authActionClient } from "@/lib/safe-action"
import { rethrowLocalized } from "../errors"
import { resolveAiProviderScopedUserId } from "../resolve-ai-scope"
import {
  aiPlatformAgentProviderArgSchema,
  aiPlatformSettingsFormSchema,
} from "../schema"

export const updateAiProviderSettingsAction = authActionClient
  .bindArgsSchemas([credentialScopeSchema, aiPlatformAgentProviderArgSchema])
  .inputSchema(aiPlatformSettingsFormSchema)
  .action(
    async ({ ctx, bindArgsParsedInputs: [scope, provider], parsedInput }) => {
      const userId = await resolveAiProviderScopedUserId(
        ctx.user,
        scope,
        "save",
      )
      await aiPlatformCredentialService
        .saveProvider({
          provider,
          input: parsedInput,
          actor: { userId: ctx.user.id },
          userId,
        })
        .catch(rethrowLocalized)
    },
  )
