import type {
  PlatformAiEmbeddingProvider,
  PlatformAiProvider,
} from "@chatbotx.io/database/partials"
import {
  embeddingModelKey,
  embeddingModelOf,
  isPlatformAiEmbeddingProvider,
} from "@chatbotx.io/database/partials"
import type { AiCredits } from "@chatbotx.io/database/repositories"
import { integrationGeminiService } from "../integration-gemini/service"
import { integrationOpenAIService } from "../integration-openai/service"
import { workspaceService } from "../workspace/service"
import { defaultModelsFor } from "./catalog"
import {
  aiPlatformCredentialService,
  usableCredentialModels,
} from "./credential-service"
import { aiPlatformCreditService } from "./credit-service"
import { resolveAiPlatformKeyOwner } from "./key-owner"

import { displayCreditPrice, type PlatformAiCreditPrice } from "./pricing"
import { AiPlatformError, type PlatformAiCapability } from "./types"

/** One enabled model as a workspace sees it: selling price only. */
export type AiPlatformWorkspaceModel = {
  model: string
  name?: string
  providerModel?: string
  capabilities: PlatformAiCapability[]
  /** Credits, markup included. Never the cost price or the markup. */
  creditPrice: PlatformAiCreditPrice
}

/** The workspace owner's AI credits, in credits (up to 6 decimals). */
export type AiPlatformWorkspaceCredits = {
  limit: number
  used: number
  /** `limit - used`; may be negative after concurrent or multi-step runs. */
  remaining: number
}

/**
 * A workspace's AI Platform status. Built for workspace members and API
 * callers: it never carries a key, a cost price or the markup.
 */
export type AiPlatformWorkspaceStatus = {
  enabled: boolean
  free: boolean
  autoReply: boolean
  /** The workspace's tenant has an active provider with enabled models. */
  available: boolean
  /** Why it is not available; only `notConfigured`, with no detail. */
  reason?: "notConfigured"
  provider?: PlatformAiProvider
  models: AiPlatformWorkspaceModel[]
  defaultModels: Partial<Record<PlatformAiCapability, string>>
  credits: AiPlatformWorkspaceCredits
}

const toCredits = (
  credits: AiCredits | undefined,
): AiPlatformWorkspaceCredits => ({
  limit: Number(credits?.limit ?? 0),
  used: Number(credits?.used ?? 0),
  remaining: Number(credits?.remaining ?? 0),
})

/**
 * What a workspace embeds AI files with right now (see
 * `getEmbeddingAvailability`). `modelKey` is what `AIFile.embeddingModelKey`
 * holds for files embedded this way.
 */
export type EmbeddingAvailability =
  | {
      kind: "own"
      provider: PlatformAiEmbeddingProvider
      model: string
      modelKey: string
    }
  | {
      kind: "aiPlatform"
      provider: PlatformAiEmbeddingProvider
      model: string
      modelKey: string
      /** The workspace owner holds the key: nothing is charged. */
      free: boolean
      /** Whose AI credits pay for the embeddings. */
      ownerId: string
    }
  | { kind: "none" }

type ActiveConfig = {
  free: boolean
  provider: PlatformAiProvider
  models: AiPlatformWorkspaceModel[]
  defaultModels: Partial<Record<PlatformAiCapability, string>>
}

/**
 * The tenant's active provider and its enabled models at selling price, or
 * `undefined` when the tenant has none. Reads the current configuration and never
 * decrypts the key.
 */
const loadActiveConfig = async (props: {
  ownerId: string
  tenantId: string
}): Promise<ActiveConfig | undefined> => {
  const config = await aiPlatformCredentialService.resolveConfiguration(props)
  if (!config) {
    return
  }
  const { entries, provider, free, markupBps, catalog, defaultModels } = config
  const byModel = new Map(entries.map((entry) => [entry.model, entry]))
  const models = config.models.flatMap(({ model, pricing }) => {
    const entry = byModel.get(model)
    return !entry || entry.capabilities.length === 0
      ? []
      : [
          {
            model,
            name: entry.name,
            providerModel: entry.providerModel,
            capabilities: entry.capabilities,
            creditPrice: displayCreditPrice(pricing, markupBps, free),
          },
        ]
  })
  if (models.length === 0) {
    return
  }
  return {
    provider,
    free,
    models,
    defaultModels: defaultModelsFor({
      catalog,
      provider,
      enabledModels: models.map(({ model }) => model),
      preferred: defaultModels,
    }),
  }
}

/**
 * A workspace's use of the AI Platform: the status shown on the Integrations
 * card and by `aiPlatform.get`, and the on/off switch. The UI (server action)
 * and the public API call the same methods.
 */
class AiPlatformWorkspaceService {
  /**
   * Whether the AI Platform is offered to a workspace (its tenant has an
   * active provider with enabled models). For deciding
   * whether to show the Integrations entry.
   */
  async isAvailable(props: { workspaceId: string }): Promise<boolean> {
    const workspace = await workspaceService.findById({
      fresh: true,
      id: props.workspaceId,
    })
    return (
      workspace.aiPlatformEnabled ||
      (await loadActiveConfig(workspace)) !== undefined
    )
  }

  async getStatus(props: {
    workspaceId: string
  }): Promise<AiPlatformWorkspaceStatus> {
    const workspace = await workspaceService.findById({
      fresh: true,
      id: props.workspaceId,
    })
    const [config, credits] = await Promise.all([
      loadActiveConfig({
        tenantId: workspace.tenantId,
        ownerId: workspace.ownerId,
      }),
      aiPlatformCreditService.getCredits(workspace.ownerId),
    ])
    const base = {
      enabled: workspace.aiPlatformEnabled,
      autoReply:
        workspace.aiPlatformEnabled && Boolean(workspace.aiPlatformAutoReply),
      free: false,
      credits: toCredits(credits),
    }
    if (!config) {
      return {
        ...base,
        available: false,
        reason: "notConfigured",
        models: [],
        defaultModels: {},
      }
    }
    return { ...base, available: true, ...config }
  }

  /**
   * The one decision of which embedding model a workspace uses: the gates
   * (`aiFileService.assertEmbeddingProviderConfigured`), the AI file badges
   * and the worker (`resolveEmbeddingModel`) all read it. In order:
   * 1. the workspace's own OpenAI key, then its own Gemini key (never
   *    charged, as before the AI Platform);
   * 2. the AI Platform, when the workspace turned it on and the tenant's
   *    active provider can embed (OpenAI or Gemini) with its embedding model
   *    enabled; Claude and DeepSeek cannot, so they give `none`;
   * 3. `none`.
   *
   * Router-safe: the key is never decrypted. Whether the
   * key still decrypts is only known when the model is built.
   */
  async getEmbeddingAvailability(
    workspaceId: string,
  ): Promise<EmbeddingAvailability> {
    const [openai, gemini] = await Promise.all([
      integrationOpenAIService.findByWorkspaceId(workspaceId),
      integrationGeminiService.findByWorkspaceId(workspaceId),
    ])
    // The workspace's own OpenAI key wins over its own Gemini key.
    const own = (
      [
        ["openai", openai],
        ["gemini", gemini],
      ] as const
    ).find(([, integration]) => integration)?.[0]
    if (own) {
      const model = embeddingModelOf[own]
      return {
        kind: "own",
        provider: own,
        model,
        modelKey: embeddingModelKey(own, model),
      }
    }

    const workspace = await workspaceService.findById({
      fresh: true,
      id: workspaceId,
    })
    if (!workspace.aiPlatformEnabled) {
      return { kind: "none" }
    }
    const owner = await resolveAiPlatformKeyOwner(workspace.tenantId)
    if (!owner.ok) {
      return { kind: "none" }
    }
    const config = await aiPlatformCredentialService.activeConfiguration(
      owner.userId,
    )
    if (!(config && isPlatformAiEmbeddingProvider(config.row.provider))) {
      return { kind: "none" }
    }
    const provider = config.row.provider
    const model = embeddingModelOf[provider]
    const free = owner.userId !== null && workspace.ownerId === owner.userId
    const enabled = usableCredentialModels(
      config.row,
      config.entries,
      free,
    ).some((entry) => entry.model === model)
    if (!enabled) {
      return { kind: "none" }
    }
    return {
      kind: "aiPlatform",
      provider,
      model,
      modelKey: embeddingModelKey(provider, model),
      // Root keys have no user owner, so a root workspace is never free.
      free,
      ownerId: workspace.ownerId,
    }
  }

  /**
   * Turns the AI Platform on or off for a workspace, through
   * `workspaceService.update` (drops the workspace cache at once and writes
   * the "updated the workspace configuration" audit row). Turning it on is
   * refused with `notConfigured` while the tenant has no active provider;
   * turning it off always works. Returns the new status.
   */
  async setEnabled(props: {
    workspaceId: string
    enabled?: boolean
    autoReply?: boolean
  }): Promise<AiPlatformWorkspaceStatus> {
    const { enabled, autoReply } = props
    if (
      (enabled === undefined && autoReply === undefined) ||
      (enabled === false && autoReply)
    ) {
      throw new AiPlatformError("notConfigured")
    }
    if (enabled || autoReply) {
      const status = await this.getStatus(props)
      if (!status.available || (autoReply && !(enabled ?? status.enabled))) {
        throw new AiPlatformError(
          "notConfigured",
          "AI Platform is not set up for this workspace",
        )
      }
    }
    const nextAutoReply = enabled === false ? false : autoReply
    await workspaceService.update({
      id: props.workspaceId,
      data: {
        ...(enabled === undefined ? {} : { aiPlatformEnabled: enabled }),
        ...(nextAutoReply === undefined
          ? {}
          : { aiPlatformAutoReply: nextAutoReply }),
      },
    })
    return await this.getStatus(props)
  }
}

export const aiPlatformWorkspaceService = new AiPlatformWorkspaceService()
