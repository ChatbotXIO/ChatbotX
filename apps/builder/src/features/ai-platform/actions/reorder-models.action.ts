"use server"

import { aiPlatformModelService } from "@chatbotx.io/business/ai-platform"
import { authActionClient } from "@/lib/safe-action"
import { runAiPlatformAction } from "../lib/ai-platform-errors"
import {
  aiPlatformScopeKinds,
  reorderAiPlatformModelsSchema,
} from "../schema/action"
import { resolveAiPlatformScope } from "../scope"

// Platform administration is exempt from the workspace public API (invariant 23).
export const reorderAiPlatformModelsAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(reorderAiPlatformModelsSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user)
    return await runAiPlatformAction(() =>
      aiPlatformModelService.reorder({ scope, ...parsedInput }),
    )
  })
