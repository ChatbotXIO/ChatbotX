"use server"

import { aiPlatformCredentialService } from "@chatbotx.io/business/ai-platform"
import { authActionClient } from "@/lib/safe-action"
import { runAiPlatformAction } from "../lib/ai-platform-errors"
import {
  aiPlatformScopeKinds,
  saveAiPlatformModelsSchema,
} from "../schema/action"
import { resolveAiPlatformScope } from "../scope"

/**
 * Replaces a provider's enabled models, their cost prices (micro-USD) and the
 * chosen defaults, and applies the edits of its model list (names, provider
 * keys, order, deletions) in the same transaction.
 */
export const saveAiPlatformModelsAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(saveAiPlatformModelsSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user)
    await runAiPlatformAction(() =>
      aiPlatformCredentialService.saveModels({ scope, ...parsedInput }),
    )
  })
