"use server"

import { aiPlatformModelService } from "@chatbotx.io/business/ai-platform"
import { authActionClient } from "@/lib/safe-action"
import { runAiPlatformAction } from "../lib/ai-platform-errors"
import {
  aiPlatformScopeKinds,
  deleteAiPlatformModelSchema,
} from "../schema/action"
import { resolveAiPlatformScope } from "../scope"

// Platform administration is exempt from the workspace public API (invariant 23).
export const deleteAiPlatformModelAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(deleteAiPlatformModelSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user)
    return await runAiPlatformAction(() =>
      aiPlatformModelService.remove({ scope, ...parsedInput }),
    )
  })
