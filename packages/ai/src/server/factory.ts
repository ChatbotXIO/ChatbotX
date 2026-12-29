import { normalizeAIModelId } from "@chatbotx.io/business/ai-platform/client"
import { db } from "@chatbotx.io/database/client"
import type {
  IntegrationClaudeModel,
  IntegrationDeepseekModel,
  IntegrationGeminiModel,
  IntegrationMuseModel,
  IntegrationOpenAIModel,
  IntegrationOpenaiCompatibleModel,
  IntegrationOpenrouterModel,
} from "@chatbotx.io/database/types"
import { secretTextAuthSchema } from "@chatbotx.io/sdk"
import type { ImageModel } from "ai"
import { providerSdkFactories } from "../core/factory"
import { aiProviderLabels } from "../models/post-ai-catalog"
import { aiProviders, byokAiProviders } from "../schemas"
import { createOwnKeyFetch } from "./own-key-fetch"

/**
 * Any AI integration row that carries a `secretText` auth + model config.
 * All provider integrations share this shape, so the factory accepts the union.
 */
export type AIIntegrationModel =
  | IntegrationOpenAIModel
  | IntegrationGeminiModel
  | IntegrationClaudeModel
  | IntegrationDeepseekModel
  | IntegrationOpenrouterModel
  | IntegrationMuseModel

export type OpenaiCompatibleAIIntegrationModel =
  IntegrationOpenaiCompatibleModel

export type AIProviderInstance = ReturnType<
  (typeof providerSdkFactories)[keyof typeof providerSdkFactories]
>

export async function getAIIntegrationInDB(props: {
  workspaceId: string
  provider: string
  autoReply?: boolean
}) {
  const { workspaceId, provider, autoReply } = props

  const where = {
    workspaceId,
    ...(autoReply === undefined ? {} : { autoReply }),
  }

  switch (provider) {
    case aiProviders.enum.openai:
      return await db.query.integrationOpenaiModel.findFirst({
        where,
      })
    case aiProviders.enum.gemini:
      return await db.query.integrationGeminiModel.findFirst({
        where,
      })
    case aiProviders.enum.claude:
      return await db.query.integrationClaudeModel.findFirst({
        where,
      })
    case aiProviders.enum.deepseek:
      return await db.query.integrationDeepseekModel.findFirst({
        where,
      })
    case aiProviders.enum.openrouter:
      return await db.query.integrationOpenrouterModel.findFirst({
        where,
      })
    case aiProviders.enum.muse:
      return await db.query.integrationMuseModel.findFirst({
        where,
      })
    // No integration row: an AI Platform run resolves its key per run with
    // `resolvePlatformGrant` (`createPlatformLanguageModel`). Returning null
    // here keeps `getCachedAIIntegration` from ever caching a grant.
    case aiProviders.enum.aiPlatform:
      return null
    default:
      return null
  }
}

export async function getOpenaiCompatibleAutoReplyIntegrationInDB(props: {
  workspaceId: string
}) {
  return await db.query.integrationOpenaiCompatibleModel.findFirst({
    where: {
      autoReply: true,
      enabled: true,
      workspaceId: props.workspaceId,
    },
    orderBy: (table, { asc }) => [asc(table.createdAt)],
  })
}

export async function getOpenaiCompatibleIntegrationInDB(props: {
  workspaceId: string
  id: string
  autoReply?: boolean
}) {
  return await db.query.integrationOpenaiCompatibleModel.findFirst({
    where: {
      id: props.id,
      workspaceId: props.workspaceId,
      ...(props.autoReply === undefined ? {} : { autoReply: props.autoReply }),
    },
  })
}

function resolveProviderFactory(provider: string) {
  const parsed = byokAiProviders.safeParse(provider)
  if (!parsed.success) {
    throw new Error(`Unsupported provider: ${provider}`)
  }
  return providerSdkFactories[parsed.data]
}

const ownKeyOf = (model: AIIntegrationModel, provider: string) => ({
  keyId: provider,
  keyName: aiProviderLabels[byokAiProviders.parse(provider)],
  workspaceId: model.workspaceId,
})

export function createAIProviderInstance(props: {
  model: AIIntegrationModel
  provider: string
}): AIProviderInstance {
  const { model, provider } = props
  const authParsed = secretTextAuthSchema.safeParse(model.auth)
  if (!authParsed.success) {
    throw new Error("Invalid AI integration auth configuration")
  }

  const createProvider = resolveProviderFactory(provider)

  return createProvider({
    apiKey: authParsed.data.secretText,
    fetch: createOwnKeyFetch(ownKeyOf(model, provider)),
  })
}

export function getAIModel(model: AIIntegrationModel, provider: string) {
  return createAIProviderInstance({ model, provider })
}

export { normalizeAIModelId } from "@chatbotx.io/business/ai-platform/client"
export function createAIModelInstance(props: {
  model: AIIntegrationModel
  provider: string
  modelId: string
  traceId?: string
}) {
  const { model, provider, modelId } = props
  const providerInstance = createAIProviderInstance({ model, provider })
  const normalizedModelId = normalizeAIModelId(provider, modelId)

  return providerInstance(normalizedModelId)
}

export function createAIImageModelInstance(props: {
  model: AIIntegrationModel
  provider: string
  modelId: string
}) {
  const { model, provider, modelId } = props
  const authParsed = secretTextAuthSchema.safeParse(model.auth)
  if (!authParsed.success) {
    throw new Error("Invalid AI integration auth configuration")
  }

  const createProvider = resolveProviderFactory(provider)

  // OpenAI removed `response_format` from the images endpoint. The AI SDK
  // still adds it for dall-e models, so we strip it and convert URL responses
  // to base64 inline so the SDK schema validation still passes.
  const normalizedModelId = normalizeAIModelId(provider, modelId)
  const isDallE =
    provider === aiProviders.enum.openai &&
    normalizedModelId.startsWith("dall-e")

  const providerInstance = createProvider({
    apiKey: authParsed.data.secretText,
    fetch: createOwnKeyFetch(
      ownKeyOf(model, provider),
      isDallE ? createDallEImageFetch() : undefined,
    ),
  })

  if ("image" in providerInstance) {
    return providerInstance.image(normalizedModelId) as ImageModel
  }

  // `@ai-sdk/openai-compatible` exposes only `imageModel()`.
  if (provider === aiProviders.enum.muse && "imageModel" in providerInstance) {
    return providerInstance.imageModel(normalizedModelId) as ImageModel
  }

  throw new Error(`Provider ${provider} does not support image generation`)
}

function createDallEImageFetch(): typeof globalThis.fetch {
  return async (url, inputInit) => {
    const urlStr = url instanceof URL ? url.href : String(url)

    if (!urlStr.includes("/images/generations")) {
      return globalThis.fetch(url, inputInit)
    }

    let patchedInit = inputInit
    if (inputInit?.body && typeof inputInit.body === "string") {
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(inputInit.body) as Record<string, unknown>
        const { response_format: _stripped, ...rest } = parsed
        patchedInit = { ...inputInit, body: JSON.stringify(rest) }
      } catch {
        // leave body unchanged if parsing fails
        patchedInit = inputInit
      }
    }

    const response = await globalThis.fetch(url, patchedInit)
    if (!response.ok) {
      return response
    }

    const text = await response.text()
    let json: {
      data?: Array<{
        url?: string
        b64_json?: string
        revised_prompt?: string
      }>
    }
    try {
      json = JSON.parse(text)
    } catch {
      return new Response(text, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      })
    }

    if (!Array.isArray(json.data)) {
      return new Response(text, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      })
    }

    json.data = await Promise.all(
      json.data.map(async (item) => {
        if (item.url && !item.b64_json) {
          const imgRes = await globalThis.fetch(item.url)
          if (!imgRes.ok) {
            return item
          }
          const buf = await imgRes.arrayBuffer()
          return { ...item, b64_json: Buffer.from(buf).toString("base64") }
        }
        return item
      }),
    )

    return new Response(JSON.stringify(json), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  }
}
