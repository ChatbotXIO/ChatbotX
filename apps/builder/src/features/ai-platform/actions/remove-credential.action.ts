"use server"

import { aiPlatformCredentialService } from "@chatbotx.io/business/ai-platform"
import { authActionClient } from "@/lib/safe-action"
import { runAiPlatformAction } from "../lib/ai-platform-errors"
import {
  aiPlatformProviderInputSchema,
  aiPlatformScopeKinds,
} from "../schema/action"
import { resolveAiPlatformScope } from "../scope"

/** Deletes a provider key and its models. */
export const removeAiPlatformCredentialAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(aiPlatformProviderInputSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user)
    await runAiPlatformAction(() =>
      aiPlatformCredentialService.removeKey({
        scope,
        provider: parsedInput.provider,
      }),
    )
  })
