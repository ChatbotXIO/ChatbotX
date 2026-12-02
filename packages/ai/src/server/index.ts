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
export * from "./platform-model"
export * from "./prompt-utils"
export * from "./runtime-integration"
export * from "./services/ai-context-service"
export * from "./services/call-summarizer"
export * from "./services/summarizer"
export * from "./services/translation-model"
export * from "./services/translator"
export * from "./tools"
export * from "./toolset"

import { invalidateAIIntegrationCache } from "./cache"
import { createAIModelInstance } from "./factory"
import { findRuntimeAIIntegration } from "./runtime-integration"

export const aiIntegrationService = {
  /** The runtime boundary: workspace rows as-is, platform rows with a grant. */
  findBy: findRuntimeAIIntegration,
  createAIInstance: createAIModelInstance,
  invalidateCache: invalidateAIIntegrationCache,
}
