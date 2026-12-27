"use server"

import { aiPlatformCredentialService } from "@chatbotx.io/business/ai-platform"
import { authActionClient } from "@/lib/safe-action"
import { runAiPlatformAction } from "../lib/ai-platform-errors"
import {
  aiPlatformScopeKinds,
  deactivateAiPlatformProviderSchema,
} from "../schema/action"
import { resolveAiPlatformScope } from "../scope"

/** Platform administration: scope comes from the authenticated administrator. */
export const deactivateAiPlatformProviderAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(deactivateAiPlatformProviderSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user)
    await runAiPlatformAction(() =>
      aiPlatformCredentialService.deactivateProvider({
        scope,
        provider: parsedInput.provider,
        expectedVersion: parsedInput.expectedVersion,
      }),
    )
  })
