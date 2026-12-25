"use server"

import { aiPlatformUsageService } from "@chatbotx.io/business/ai-platform"
import { authActionClient } from "@/lib/safe-action"
import {
  aiPlatformScopeKinds,
  listAiPlatformUsageSchema,
} from "../schema/action"
import { resolveAiPlatformScope } from "../scope"

/** Rows per page of the Usage tab. */
const USAGE_PAGE_SIZE = 100

/**
 * Read-only: the AI Platform usage rollup (calls, tokens, cost price,
 * credits charged) of the caller's own tenant, filtered by day range,
 * account email, workspace, provider and model. The tenant comes from the session,
 * never from input. Platform administration: exempt from the public API
 * (invariant 23), like the other actions of this screen.
 */
export const listAiPlatformUsageAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(listAiPlatformUsageSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user, "usage")
    return await aiPlatformUsageService.listForScope({
      scope,
      ...parsedInput,
      limit: USAGE_PAGE_SIZE,
    })
  })
