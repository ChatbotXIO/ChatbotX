"use server"

import { aiPlatformModelService } from "@chatbotx.io/business/ai-platform"
import { authActionClient } from "@/lib/safe-action"
import { runAiPlatformAction } from "../lib/ai-platform-errors"
import {
  aiPlatformScopeKinds,
  updateAiPlatformModelSchema,
} from "../schema/action"
import { resolveAiPlatformScope } from "../scope"

// Platform administration is exempt from the workspace public API (invariant 23).
export const updateAiPlatformModelAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(updateAiPlatformModelSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user)
    return await runAiPlatformAction(() =>
      aiPlatformModelService.update({
        scope,
        provider: parsedInput.provider,
        input: parsedInput.edit,
      }),
    )
  })
