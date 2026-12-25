"use server"

import { aiPlatformCredentialService } from "@chatbotx.io/business/ai-platform"
import { authActionClient } from "@/lib/safe-action"
import { runAiPlatformAction } from "../lib/ai-platform-errors"
import {
  aiPlatformScopeKinds,
  removeAiPlatformKeySchema,
} from "../schema/action"
import { resolveAiPlatformScope } from "../scope"

/** Clears a key and deactivates its provider. */
export const removeAiPlatformCredentialAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(removeAiPlatformKeySchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user)
    await runAiPlatformAction(() =>
      aiPlatformCredentialService.removeKey({
        scope,
        ...parsedInput,
      }),
    )
  })
