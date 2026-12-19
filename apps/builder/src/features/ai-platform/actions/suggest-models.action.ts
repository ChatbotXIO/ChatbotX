"use server"

import { aiPlatformModelService } from "@chatbotx.io/business/ai-platform"
import { authActionClient } from "@/lib/safe-action"
import { runAiPlatformAction } from "../lib/ai-platform-errors"
import {
  aiPlatformProviderInputSchema,
  aiPlatformScopeKinds,
} from "../schema/action"
import { resolveAiPlatformScope } from "../scope"

// Platform administration is exempt from the workspace public API (invariant 23).
export const suggestAiPlatformModelsAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(aiPlatformProviderInputSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user)
    return await runAiPlatformAction(() =>
      aiPlatformModelService.suggest({ scope, ...parsedInput }),
    )
  })
