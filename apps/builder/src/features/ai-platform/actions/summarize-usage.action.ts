"use server"

import { aiPlatformUsageService } from "@chatbotx.io/business/ai-platform"
import { authActionClient } from "@/lib/safe-action"
import {
  aiPlatformScopeKinds,
  summarizeAiPlatformUsageSchema,
} from "../schema/action"
import { resolveAiPlatformScope } from "../scope"

/**
 * Read-only: totals (calls, tokens, cost price, credits charged) of the
 * caller's own tenant usage under the Usage page's filters, across every
 * page. The tenant comes from the session, never from input. Platform
 * administration: exempt from the public API (invariant 23).
 */
export const summarizeAiPlatformUsageAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(summarizeAiPlatformUsageSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user, "usage")
    return await aiPlatformUsageService.summarizeForScope({
      scope,
      ...parsedInput,
    })
  })
