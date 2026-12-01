/**
 * INTERNAL — raw AI integration rows, `auth` included. Not exported from
 * `@chatbotx.io/ai/server`: runtime code reads integrations only through
 * `findRuntimeAIIntegration` (`aiIntegrationService.findBy`), which resolves a
 * platform-managed row into an in-memory grant; display code uses
 * `findAIIntegrationForDisplay`. Guarded by `runtime-boundary.test.ts`.
 */
import { db } from "@chatbotx.io/database/client"
import type {
  IntegrationClaudeModel,
  IntegrationDeepseekModel,
  IntegrationGeminiModel,
  IntegrationMuseModel,
  IntegrationOpenAIModel,
  IntegrationOpenrouterModel,
} from "@chatbotx.io/database/types"
import { invalidateCacheKeys, withCache } from "@chatbotx.io/redis"
import { env } from "../../keys"
import { aiProviders } from "../../schemas"

/** A stored AI integration row (one table per provider, same shape). */
export type AIIntegrationRow =
  | IntegrationOpenAIModel
  | IntegrationGeminiModel
  | IntegrationClaudeModel
  | IntegrationDeepseekModel
  | IntegrationOpenrouterModel
  | IntegrationMuseModel

export type AIIntegrationLookup = {
  workspaceId: string
  provider: string
  autoReply?: boolean
}

export async function getAIIntegrationInDB(
  props: AIIntegrationLookup,
): Promise<AIIntegrationRow | null | undefined> {
  const { workspaceId, provider, autoReply } = props

  const where = {
    workspaceId,
    ...(autoReply === undefined ? {} : { autoReply }),
  }

  switch (provider) {
    case aiProviders.enum.openai:
      return await db.query.integrationOpenaiModel.findFirst({ where })
    case aiProviders.enum.gemini:
      return await db.query.integrationGeminiModel.findFirst({ where })
    case aiProviders.enum.claude:
      return await db.query.integrationClaudeModel.findFirst({ where })
    case aiProviders.enum.deepseek:
      return await db.query.integrationDeepseekModel.findFirst({ where })
    case aiProviders.enum.openrouter:
      return await db.query.integrationOpenrouterModel.findFirst({ where })
    case aiProviders.enum.muse:
      return await db.query.integrationMuseModel.findFirst({ where })
    default:
      return null
  }
}

export const getAIIntegrationCachedKey = (
  props: Record<string, string | number | boolean | undefined>,
) => {
  const sortedKeys = Object.keys(props)
    .filter((key) => props[key] !== undefined)
    .sort()
  const keyParts = sortedKeys.map((key) => `${key}:${props[key]}`).join(":")
  return `ai-integration:${keyParts}`
}

/**
 * The cached row. For a platform-managed row the cached `auth` is only the
 * pointer `{ authType: "platformManaged" }` — never a platform key or grant.
 */
export const getCachedAIIntegration = (props: AIIntegrationLookup) =>
  withCache(
    getAIIntegrationCachedKey(props),
    () => getAIIntegrationInDB(props),
    { ttl: env.AI_INTEGRATION_CACHE_TTL_SECONDS },
  )

export const invalidateAIIntegrationCache = (
  workspaceId: string,
  provider: string,
) =>
  invalidateCacheKeys([
    getAIIntegrationCachedKey({ workspaceId, provider }),
    getAIIntegrationCachedKey({ workspaceId, provider, autoReply: true }),
    getAIIntegrationCachedKey({ workspaceId, provider, autoReply: false }),
  ])
