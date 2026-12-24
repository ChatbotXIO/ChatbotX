"use server"

import { aiPlatformModelService } from "@chatbotx.io/business/ai-platform"
import { authActionClient } from "@/lib/safe-action"
import { runAiPlatformAction } from "../lib/ai-platform-errors"
import {
  addAiPlatformSuggestedModelsSchema,
  aiPlatformScopeKinds,
} from "../schema/action"
import { resolveAiPlatformScope } from "../scope"

/**
 * Adds the suggested models an admin picked. Only ids travel from the client:
 * the suggestions themselves (names, keys, capabilities) come from the server.
 * Platform administration: exempt from the workspace public API (invariant 23).
 */
export const addAiPlatformSuggestedModelsAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(addAiPlatformSuggestedModelsSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user)
    return await runAiPlatformAction(() =>
      aiPlatformModelService.addSuggested({
        scope,
        provider: parsedInput.provider,
        models: parsedInput.models,
      }),
    )
  })
