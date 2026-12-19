"use server"

import { aiPlatformCredentialService } from "@chatbotx.io/business/ai-platform"
import { authActionClient } from "@/lib/safe-action"
import { runAiPlatformAction } from "../lib/ai-platform-errors"
import {
  aiPlatformProviderInputSchema,
  aiPlatformScopeKinds,
} from "../schema/action"
import { resolveAiPlatformScope } from "../scope"

/** Makes a provider the only active one; refused without an enabled chat model. */
export const setAiPlatformActiveProviderAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(aiPlatformProviderInputSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user)
    await runAiPlatformAction(() =>
      aiPlatformCredentialService.setActiveProvider({
        scope,
        provider: parsedInput.provider,
      }),
    )
  })
