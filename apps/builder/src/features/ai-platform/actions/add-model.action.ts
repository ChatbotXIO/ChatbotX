"use server"

import { aiPlatformModelService } from "@chatbotx.io/business/ai-platform"
import { authActionClient } from "@/lib/safe-action"
import { runAiPlatformAction } from "../lib/ai-platform-errors"
import {
  addAiPlatformModelSchema,
  aiPlatformScopeKinds,
} from "../schema/action"
import { resolveAiPlatformScope } from "../scope"

/**
 * Adds one model typed by hand to a provider's list. Platform administration:
 * exempt from the workspace public API (invariant 23).
 */
export const addAiPlatformModelAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(addAiPlatformModelSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user)
    const { provider, ...input } = parsedInput
    await runAiPlatformAction(() =>
      aiPlatformModelService.add({ scope, provider, input }),
    )
  })
