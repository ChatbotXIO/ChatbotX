import type {
  PlatformAiEmbeddingProvider,
  PlatformAiProvider,
} from "@chatbotx.io/database/partials"
import {
  embeddingModelKey,
  embeddingModelOf,
  isPlatformAiEmbeddingProvider,
  platformAiProviders,
} from "@chatbotx.io/database/partials"
import type { AiCredits } from "@chatbotx.io/database/repositories"
import { tenantService } from "../enterprise/tenant/service"
import { integrationGeminiService } from "../integration-gemini/service"
import { integrationOpenAIService } from "../integration-openai/service"
import { workspaceService } from "../workspace/service"
import { defaultModelsFor } from "./catalog"
import {
  aiPlatformCredentialService,
  parseCredentialDefaults,
  usableCredentialModels,
} from "./credential-service"
import { aiPlatformCreditService } from "./credit-service"
import { resolveAiPlatformKeyOwner } from "./key-owner"
import { aiPlatformModelService } from "./model-service"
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

/** The workspace owner's AI credits, in credits (up to 3 decimals). */
export type AiPlatformWorkspaceCredits = {
  limit: number
  used: number
  /** `limit - used`; may be slightly negative after a multi-step run. */
  remaining: number
}

/**
 * A workspace's AI Platform status. Built for workspace members and API
 * callers: it never carries a key, a cost price or the markup.
 */
export type AiPlatformWorkspaceStatus = {
  enabled: boolean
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
  provider: PlatformAiProvider
  models: AiPlatformWorkspaceModel[]
  defaultModels: Partial<Record<PlatformAiCapability, string>>
}

/**
 * The tenant's active provider and its enabled models at selling price, or
 * `undefined` when the tenant has none. Reads only cached rows; never
 * decrypts the key.
 */
const loadActiveConfig = async (props: {
  ownerId: string
  tenantId: string
}): Promise<ActiveConfig | undefined> => {
  const owner = await resolveAiPlatformKeyOwner(props.tenantId)
  if (!owner.ok) {
    return
  }
  const [row, tenant, entries] = await Promise.all([
    aiPlatformCredentialService.findActiveRowForOwner(owner.userId),
    tenantService.findById(props.tenantId),
    aiPlatformModelService.entriesForOwner(owner.userId),
  ])
  const provider = platformAiProviders.safeParse(row?.provider)
  if (!(row && tenant && provider.success)) {
    return
  }
  // A model the owner no longer lists has no entry: it cannot run, so it is
  // not offered.
  const providerEntries = entries.filter(
    (entry) => entry.provider === provider.data,
  )
  const byModel = new Map(providerEntries.map((entry) => [entry.model, entry]))
  const models = usableCredentialModels(
    row,
    entries,
    owner.userId !== null && props.ownerId === owner.userId,
  ).flatMap(({ model, pricing }) => {
    const entry = byModel.get(model)
    return !entry || entry.capabilities.length === 0
      ? []
      : [
          {
            model,
            name: entry.name,
            providerModel: entry.providerModel,
            capabilities: entry.capabilities,
            creditPrice: displayCreditPrice(pricing, tenant.aiCreditMarkupBps),
          },
        ]
  })
  if (models.length === 0) {
    return
  }
  return {
    provider: provider.data,
    models,
    defaultModels: defaultModelsFor({
      catalog: await aiPlatformModelService.getCatalog(owner.userId),
      provider: provider.data,
      enabledModels: models.map(({ model }) => model),
      preferred: parseCredentialDefaults(row),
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
   * active provider with enabled models). Cached reads only; for deciding
   * whether to show the Integrations entry.
   */
  async isAvailable(props: { workspaceId: string }): Promise<boolean> {
    const workspace = await workspaceService.findById({
      id: props.workspaceId,
    })
    const config = await loadActiveConfig({
      tenantId: workspace.tenantId,
      ownerId: workspace.ownerId,
    })
    return config !== undefined
  }

  async getStatus(props: {
    workspaceId: string
  }): Promise<AiPlatformWorkspaceStatus> {
    const workspace = await workspaceService.findById({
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
   * Router-safe: cached reads only, the key is never decrypted. Whether the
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

    const workspace = await workspaceService.findById({ id: workspaceId })
    if (!workspace.aiPlatformEnabled) {
      return { kind: "none" }
    }
    const owner = await resolveAiPlatformKeyOwner(workspace.tenantId)
    if (!owner.ok) {
      return { kind: "none" }
    }
    const row = await aiPlatformCredentialService.findActiveRowForOwner(
      owner.userId,
    )
    const provider = platformAiProviders.safeParse(row?.provider)
    if (!(row && provider.success)) {
      return { kind: "none" }
    }
    if (!isPlatformAiEmbeddingProvider(provider.data)) {
      return { kind: "none" }
    }
    const model = embeddingModelOf[provider.data]
    const entries = await aiPlatformModelService.entriesForOwner(owner.userId)
    const enabled = usableCredentialModels(
      row,
      entries,
      owner.userId !== null && workspace.ownerId === owner.userId,
    ).some((entry) => entry.model === model)
    if (!enabled) {
      return { kind: "none" }
    }
    return {
      kind: "aiPlatform",
      provider: provider.data,
      model,
      modelKey: embeddingModelKey(provider.data, model),
      // Root keys have no user owner, so a root workspace is never free.
      free: owner.userId !== null && workspace.ownerId === owner.userId,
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
    enabled: boolean
  }): Promise<AiPlatformWorkspaceStatus> {
    if (props.enabled) {
      const status = await this.getStatus(props)
      if (!status.available) {
        throw new AiPlatformError(
          "notConfigured",
          "AI Platform is not set up for this workspace",
        )
      }
    }
    await workspaceService.update({
      id: props.workspaceId,
      data: { aiPlatformEnabled: props.enabled },
    })
    return await this.getStatus(props)
  }
}

export const aiPlatformWorkspaceService = new AiPlatformWorkspaceService()
