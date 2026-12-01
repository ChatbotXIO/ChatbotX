import type { PlatformCallMetadata } from "@chatbotx.io/business/ai-platform-credential"
import { db } from "@chatbotx.io/database/client"
import { normalizeLegacyAIModelId } from "@chatbotx.io/database/partials/ai-models/legacy"
import type { IntegrationOpenaiCompatibleModel } from "@chatbotx.io/database/types"
import { secretTextAuthSchema } from "@chatbotx.io/sdk"
import type { ImageModel } from "ai"
import { providerSdkFactories } from "../core/factory"
import { type AIProvider, aiProviders } from "../schemas"
import type { AIIntegrationRow } from "./internal/integration-store"
import { createPlatformAdmissionFetch } from "./platform-model"
import type { RuntimeAIIntegration } from "./runtime-integration"

type Fetch = typeof globalThis.fetch

/**
 * A stored AI integration row (`auth` included). Kept as the historical name;
 * the model factories below take `RuntimeAIIntegration` instead, which only
 * the runtime boundary (`findRuntimeAIIntegration`) produces.
 */
export type AIIntegrationModel = AIIntegrationRow

export type OpenaiCompatibleAIIntegrationModel =
  IntegrationOpenaiCompatibleModel

export type AIProviderInstance = ReturnType<
  (typeof providerSdkFactories)[keyof typeof providerSdkFactories]
>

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
  const parsed = aiProviders.safeParse(provider)
  if (!parsed.success) {
    throw new Error(`Unsupported provider: ${provider}`)
  }
  return providerSdkFactories[parsed.data as AIProvider]
}

type ProviderAuth = { apiKey: string; fetch?: Fetch }

/**
 * The key and fetch a provider instance is built with. A platform grant gets
 * its key plus the admission fetch (every HTTP request admitted once); a
 * workspace row keeps parsing its own `secretText` exactly as before.
 * `baseFetch` is wrapped, never replaced, so admission stays outermost.
 */
function resolveProviderAuth(
  integration: RuntimeAIIntegration,
  provider: string,
  call: PlatformCallMetadata,
  baseFetch?: Fetch,
): ProviderAuth {
  if (integration.credentialSource === "platform") {
    const grant = integration.platformGrant
    if (grant.provider !== provider) {
      throw new Error("Platform AI grant does not match the requested provider")
    }
    return {
      apiKey: grant.apiKey,
      fetch: createPlatformAdmissionFetch(grant, call, baseFetch),
    }
  }
  const authParsed = secretTextAuthSchema.safeParse(integration.auth)
  if (!authParsed.success) {
    throw new Error("Invalid AI integration auth configuration")
  }
  return {
    apiKey: authParsed.data.secretText,
    ...(baseFetch ? { fetch: baseFetch } : {}),
  }
}

/** Internal: the one place a provider SDK instance is built from a key. */
function buildProvider(props: {
  provider: string
  apiKey: string
  fetch?: Fetch
}): AIProviderInstance {
  const createProvider = resolveProviderFactory(props.provider)
  return createProvider({
    apiKey: props.apiKey,
    ...(props.fetch ? { fetch: props.fetch } : {}),
  })
}

/**
 * `call` is the one (model, capability) this instance may serve: on a
 * platform key every request it sends is admitted as that call, so it must be
 * the model the caller then picks from the instance. Ignored for an own key.
 */
export function createAIProviderInstance(props: {
  model: RuntimeAIIntegration
  provider: string
  call: PlatformCallMetadata
}): AIProviderInstance {
  const { model, provider, call } = props
  return buildProvider({
    provider,
    ...resolveProviderAuth(model, provider, call),
  })
}

export function getAIModel(
  model: RuntimeAIIntegration,
  provider: string,
  call: PlatformCallMetadata,
) {
  return createAIProviderInstance({ model, provider, call })
}

/**
 * Key + fetch for a provider called directly over HTTP (Muse transcribe, SAM
 * segmentation) instead of through the AI SDK. The returned `fetch` must be
 * handed to `ky` — for a platform grant it is the admission fetch, so the
 * request is admitted right before it is sent.
 */
export function resolveDirectProviderAccess(
  integration: RuntimeAIIntegration,
  options: { provider: string; call: PlatformCallMetadata; baseFetch?: Fetch },
): { apiKey: string; fetch: Fetch | undefined } {
  const auth = resolveProviderAuth(
    integration,
    options.provider,
    options.call,
    options.baseFetch,
  )
  return { apiKey: auth.apiKey, fetch: auth.fetch }
}

export function normalizeAIModelId(provider: string, modelId: string) {
  const parsed = aiProviders.safeParse(provider)
  if (!parsed.success) {
    return modelId
  }

  if (
    parsed.data === aiProviders.enum.deepseek &&
    (modelId === "deepseek-chat" || modelId === "deepseek-reasoner")
  ) {
    throw new Error(
      `DeepSeek legacy model ${modelId} requires a mode-aware migration`,
    )
  }

  return normalizeLegacyAIModelId(parsed.data, modelId)
}

/** A chat (language) model; on a platform key admitted as `chat` for `modelId`. */
export function createAIModelInstance(props: {
  model: RuntimeAIIntegration
  provider: string
  modelId: string
  traceId?: string
}) {
  const { model, provider, modelId } = props
  const normalizedModelId = normalizeAIModelId(provider, modelId)
  const providerInstance = createAIProviderInstance({
    model,
    provider,
    call: { model: normalizedModelId, capability: "chat" },
  })

  return providerInstance(normalizedModelId)
}

export function createAIImageModelInstance(props: {
  model: RuntimeAIIntegration
  provider: string
  modelId: string
  capability: "imageGenerate" | "imageEdit"
}) {
  const { model, provider, modelId, capability } = props

  // OpenAI removed `response_format` from the images endpoint. The AI SDK
  // still adds it for dall-e models, so we strip it and convert URL responses
  // to base64 inline so the SDK schema validation still passes.
  const normalizedModelId = normalizeAIModelId(provider, modelId)
  const isDallE =
    provider === aiProviders.enum.openai &&
    normalizedModelId.startsWith("dall-e")

  // Admission (platform grant) wraps the DALL·E patch, so one generation
  // request is admitted once and the follow-up image download is not.
  const providerInstance = buildProvider({
    provider,
    ...resolveProviderAuth(
      model,
      provider,
      { model: normalizedModelId, capability },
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
