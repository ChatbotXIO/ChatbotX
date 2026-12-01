import { invalidateAIIntegrationCache } from "@chatbotx.io/ai/integration-cache"
import {
  aiPlatformAgentProviders,
  type IntegrationType,
} from "@chatbotx.io/database/partials"
import { z } from "zod"

// Every AI-key provider, not just the ones with a platform key: OpenRouter is
// BYOK-only but its connect/disconnect must still clear the worker's cache.
// (Kept off `aiProviderPathParam`, whose module pulls in the whole business
// barrel and its Redis client.)
const aiKeyProviders = z.enum([
  ...aiPlatformAgentProviders.options,
  "openrouter",
])

/**
 * The worker reads AI-key integrations (own key or platform pointer) through
 * a cache. Every generic Connection mutation of one of the six AI-key
 * providers (OpenRouter included, though it has no platform key) — connect,
 * switch key source, disconnect — clears it, the same
 * way the legacy `/v1/integrations/ai/{provider}` routes do, so the next AI
 * call never runs on the previous auth until the TTL expires. A no-op for
 * every other provider.
 */
export const invalidateAiIntegrationCacheFor = async (
  workspaceId: string,
  provider: IntegrationType,
): Promise<void> => {
  const aiProvider = aiKeyProviders.safeParse(provider)
  if (!aiProvider.success) {
    return
  }
  await invalidateAIIntegrationCache(workspaceId, aiProvider.data)
}
