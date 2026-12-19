"use server"

import { aiPlatformCredentialService } from "@chatbotx.io/business/ai-platform"
import { authActionClient } from "@/lib/safe-action"
import { runAiPlatformAction } from "../lib/ai-platform-errors"
import {
  aiPlatformScopeKinds,
  saveAiPlatformCredentialSchema,
} from "../schema/action"
import { resolveAiPlatformScope } from "../scope"

/** Stores or replaces a provider key (encrypted). Platform administration: no public API. */
export const saveAiPlatformCredentialAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(saveAiPlatformCredentialSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user)
    await runAiPlatformAction(() =>
      aiPlatformCredentialService.saveKey({ scope, ...parsedInput }),
    )
  })
