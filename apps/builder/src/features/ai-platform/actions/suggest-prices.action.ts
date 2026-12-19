"use server"

import { aiPlatformPriceSuggestionService } from "@chatbotx.io/business/ai-platform"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { getTranslations } from "next-intl/server"
import { z } from "zod"
import { authActionClient } from "@/lib/safe-action"
import {
  aiPlatformProviderInputSchema,
  aiPlatformScopeKinds,
} from "../schema/action"
import { resolveAiPlatformScope } from "../scope"

// Platform administration: exempt from the workspace public API (invariant 23).
export const suggestAiPlatformPricesAction = authActionClient
  .bindArgsSchemas([aiPlatformScopeKinds])
  .inputSchema(
    aiPlatformProviderInputSchema.extend({
      /** Names and keys typed but not saved yet. */
      modelOverrides: z
        .record(
          z.string().max(200),
          z.object({ name: z.string().max(120), key: z.string().max(200) }),
        )
        .optional(),
    }),
  )
  .action(async ({ ctx, bindArgsParsedInputs: [scopeKind], parsedInput }) => {
    const scope = await resolveAiPlatformScope(scopeKind, ctx.user)
    try {
      return await aiPlatformPriceSuggestionService.getPrices({
        scope,
        provider: parsedInput.provider,
        modelOverrides: parsedInput.modelOverrides,
      })
    } catch {
      const t = await getTranslations()
      throw new ChatbotXException(
        t("aiPlatform.priceSuggestions.loadFailed"),
        "aiPlatformPriceLookupFailed",
        502,
      )
    }
  })
