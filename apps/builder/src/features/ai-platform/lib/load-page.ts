import "server-only"

import { aiPlatformCredentialService } from "@chatbotx.io/business/ai-platform"
import { cache } from "react"
import type { AiPlatformScopeKind } from "../schema/action"
import { requireAiPlatformScope } from "../scope"

/**
 * The scope (from the session, or a 404) and its configuration, read once per
 * request: the AI Platform layout and its pages both call it.
 */
export const loadAiPlatformPage = cache(async (kind: AiPlatformScopeKind) => {
  const scope = await requireAiPlatformScope(kind)
  const config = await aiPlatformCredentialService.listForScope(scope)
  return { scope, config }
})
