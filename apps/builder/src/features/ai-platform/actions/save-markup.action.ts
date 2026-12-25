"use server"

import { aiPlatformCredentialService } from "@chatbotx.io/business/ai-platform"
import { authActionClient } from "@/lib/safe-action"
import { runAiPlatformAction } from "../lib/ai-platform-errors"
import {
  aiPlatformScopeKinds,
  markupPercentToBps,
  saveAiPlatformMarkupSchema,
} from "../schema/action"
import { resolveAiPlatformScope } from "../scope"

/** Sets the scope tenant's markup; the screen sends a percentage. */
export const saveAiPlatformMarkupAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(saveAiPlatformMarkupSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user)
    await runAiPlatformAction(() =>
      aiPlatformCredentialService.setMarkup({
        scope,
        markupBps: markupPercentToBps(parsedInput.markupPercent),
      }),
    )
  })
