export * from "./cache"
export * from "./cache/ai-context-store"
export * from "./cache/schema"
export * from "./embedding-model"
export * from "./factory"
export * from "./knowledge-base"
export * from "./knowledge-search"
export * from "./mcp-client"
export * from "./muse-transcribe"
export * from "./openai-compatible"
export * from "./prompt-utils"
export * from "./services/ai-context-service"
export * from "./services/call-summarizer"
export * from "./services/summarizer"
export * from "./services/translation-model"
export * from "./services/translator"
export * from "./speech"
export * from "./tools"
export * from "./toolset"
export * from "./video/provider"
export * from "./video/providers"

import { getCachedAIIntegration, invalidateAIIntegrationCache } from "./cache"
import { createAIModelInstance } from "./factory"

export const aiIntegrationService = {
  findBy: getCachedAIIntegration,
  createAIInstance: createAIModelInstance,
  invalidateCache: invalidateAIIntegrationCache,
}
