"use server"

import { aiPlatformTransactionService } from "@chatbotx.io/business/ai-platform"
import { authActionClient } from "@/lib/safe-action"
import {
  aiPlatformScopeKinds,
  findAiPlatformTransactionSchema,
  listAiPlatformTransactionsSchema,
  summarizeAiPlatformTransactionsSchema,
} from "../schema/action"
import { resolveAiPlatformScope } from "../scope"

export const listAiPlatformTransactionsAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(listAiPlatformTransactionsSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user, "usage")
    return await aiPlatformTransactionService.listForScope({
      ...parsedInput,
      scope,
    })
  })

export const summarizeAiPlatformTransactionsAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(summarizeAiPlatformTransactionsSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user, "usage")
    return await aiPlatformTransactionService.summarizeForScope({
      ...parsedInput,
      scope,
    })
  })

export const findAiPlatformTransactionAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(findAiPlatformTransactionSchema)
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user, "usage")
    return await aiPlatformTransactionService.findForScope({
      callId: parsedInput.callId,
      scope,
    })
  })
