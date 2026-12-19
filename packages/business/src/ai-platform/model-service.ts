import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import {
  embeddingModelOf,
  isPlatformAiEmbeddingProvider,
  PLATFORM_AI_MODELS_MAX,
  type PlatformAiProvider,
  platformAiCapabilities,
  platformAiCredentialCacheTag,
  platformAiDefaultModelsSchema,
  platformAiModelIdSchema,
  platformAiModelNameSchema,
  platformAiModelsSchema,
  platformAiProviderModelSchema,
  platformAiProviders,
} from "@chatbotx.io/database/partials"
import {
  type PlatformAiCatalogEntryInput,
  type PlatformAiCatalogEntryOwner,
  platformAiCatalogEntryRepository,
  platformAiCredentialRepository,
} from "@chatbotx.io/database/repositories"
import type { PlatformAiModelRow } from "@chatbotx.io/database/types"
import { withCache } from "@chatbotx.io/redis"
import { z } from "zod"
import { BaseService } from "../base.service"
import { catalogFromEntries } from "./catalog"
import { credentialOwnerOf } from "./scope"
import { platformAiSuggestedModels } from "./suggested-models"
import {
  AiPlatformError,
  type AiPlatformScope,
  type PlatformAiCapability,
  type PlatformAiCatalogEntry,
} from "./types"

const capabilitiesSchema = z.array(platformAiCapabilities)

/** A row as the runtime and the admin screen read it; unreadable JSON lists none. */
export const toCatalogEntry = (
  row: PlatformAiModelRow,
): PlatformAiCatalogEntry => ({
  provider: platformAiProviders.parse(row.provider),
  model: row.modelKey,
  name: row.name,
  providerModel: row.providerModelId,
  capabilities: capabilitiesSchema.catch([]).parse(row.capabilities),
  suggestedDefaultFor: capabilitiesSchema
    .catch([])
    .parse(row.suggestedDefaultFor),
  position: row.position,
  retiresAt: row.retirementDate,
})

/** What an admin supplies to add a model (never the provider: it is a parameter). */
export const aiPlatformModelInputSchema = z.object({
  model: platformAiModelIdSchema,
  name: platformAiModelNameSchema,
  providerModel: platformAiProviderModelSchema,
  capabilities: z.array(platformAiCapabilities).min(1).max(8),
  suggestedDefaultFor: z.array(platformAiCapabilities).max(8).default([]),
  retiresAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .default(null),
})
export type AiPlatformModelInput = z.input<typeof aiPlatformModelInputSchema>

/** One edit of an existing model: its label and its provider key. */
export const aiPlatformModelEditSchema = z.object({
  model: platformAiModelIdSchema,
  name: platformAiModelNameSchema,
  providerModel: platformAiProviderModelSchema,
})
export type AiPlatformModelEdit = z.infer<typeof aiPlatformModelEditSchema>

export type AiPlatformEntryEdits = {
  edits: AiPlatformModelEdit[]
  /** Model ids in the order they should be listed; unlisted ones follow. */
  order: string[]
  /** Model ids to delete (soft). */
  removedModels: string[]
}

const refuse = (message: string): never => {
  throw new AiPlatformError("modelNotInCatalog", message)
}

/**
 * The entries after `plan` is applied to `before` (one provider's live
 * entries), or a refusal. Pure: the same result is then written by
 * `applyEntryEdits`, so what is validated is what is stored.
 */
export const planEntryEdits = (
  before: readonly PlatformAiCatalogEntry[],
  plan: AiPlatformEntryEdits,
): PlatformAiCatalogEntry[] => {
  const byModel = new Map(before.map((entry) => [entry.model, entry]))
  if (
    new Set(plan.order).size !== plan.order.length ||
    plan.order.some((model) => !byModel.has(model))
  ) {
    refuse("The model order must contain distinct models of this provider")
  }
  const removed = new Set(plan.removedModels)
  for (const model of removed) {
    if (!byModel.has(model)) {
      refuse(`${model} is not a model of this provider`)
    }
  }
  const edited = new Map<string, AiPlatformModelEdit>()
  for (const edit of plan.edits) {
    const entry = byModel.get(edit.model)
    if (!entry || removed.has(edit.model)) {
      refuse(`${edit.model} is not a model of this provider`)
    }
    if (
      entry?.capabilities.includes("embedding") &&
      edit.providerModel !== entry.model
    ) {
      refuse(`${edit.model}: the key of an embedding model cannot change`)
    }
    edited.set(edit.model, edit)
  }
  const kept = before
    .filter((entry) => !removed.has(entry.model))
    .map((entry) => {
      const edit = edited.get(entry.model)
      return edit
        ? { ...entry, name: edit.name, providerModel: edit.providerModel }
        : entry
    })
  const rank = new Map(plan.order.map((model, index) => [model, index]))
  const listed = kept
    .filter((entry) => rank.has(entry.model))
    .sort((a, b) => (rank.get(a.model) ?? 0) - (rank.get(b.model) ?? 0))
  const rest = kept
    .filter((entry) => !rank.has(entry.model))
    .sort((a, b) => a.position - b.position)
  return [...listed, ...rest].map((entry, position) => ({
    ...entry,
    position,
  }))
}

const ownerCacheKey = (userId: PlatformAiCatalogEntryOwner): string =>
  `${platformAiCredentialCacheTag(userId)}:entries:v2`

export const assertModelsRemovable = (
  models: readonly string[],
  credential: { models: unknown; defaultModels: unknown } | undefined,
): void => {
  if (!credential) {
    return
  }
  const enabled = platformAiModelsSchema.parse(credential.models)
  const defaults = platformAiDefaultModelsSchema.parse(credential.defaultModels)
  const protectedModels = new Set([
    ...enabled.map(({ model }) => model),
    ...Object.values(defaults),
  ])
  if (models.some((model) => protectedModels.has(model))) {
    throw new AiPlatformError("modelInUse")
  }
}

/** An embedding entry is only the one model the provider embeds AI files with. */
const assertEmbeddingEntry = (
  provider: PlatformAiProvider,
  input: z.output<typeof aiPlatformModelInputSchema>,
): void => {
  if (!input.capabilities.includes("embedding")) {
    return
  }
  if (
    input.capabilities.length !== 1 ||
    !isPlatformAiEmbeddingProvider(provider) ||
    input.model !== embeddingModelOf[provider] ||
    input.providerModel !== input.model
  ) {
    refuse(`${input.model} cannot be an embedding model of ${provider}`)
  }
}

/**
 * The models of the AI Platform: what an owner (ChatbotX or a reseller)
 * offers per provider. A model is added by hand or from the suggestions in
 * code; its id never changes, its name, provider key and position can.
 * Every write drops the owner's cached rows (the credential tag).
 */
class AiPlatformModelService extends BaseService {
  async suggest(props: {
    scope: AiPlatformScope
    provider: PlatformAiProvider
  }) {
    const provider = platformAiProviders.parse(props.provider)
    const entries = await this.listProvider({
      userId: credentialOwnerOf(props.scope),
      provider,
    })
    const added = new Set(entries.map(({ model }) => model))
    return platformAiSuggestedModels[provider].map((entry) => ({
      ...entry,
      added: added.has(entry.model),
    }))
  }

  async getCatalog(userId: PlatformAiCatalogEntryOwner) {
    return catalogFromEntries(await this.entriesForOwner(userId))
  }

  async update(props: {
    scope: AiPlatformScope
    provider: PlatformAiProvider
    input: AiPlatformModelEdit
  }): Promise<void> {
    const edit = aiPlatformModelEditSchema.parse(props.input)
    await this.edit({
      ...props,
      plan: { edits: [edit], order: [], removedModels: [] },
    })
  }

  async remove(props: {
    scope: AiPlatformScope
    provider: PlatformAiProvider
    model: string
  }): Promise<void> {
    const model = platformAiModelIdSchema.parse(props.model)
    await this.edit({
      ...props,
      plan: { edits: [], order: [], removedModels: [model] },
    })
  }

  async reorder(props: {
    scope: AiPlatformScope
    provider: PlatformAiProvider
    models: string[]
  }): Promise<void> {
    const order = z
      .array(platformAiModelIdSchema)
      .max(PLATFORM_AI_MODELS_MAX)
      .parse(props.models)
    await this.edit({ ...props, plan: { edits: [], order, removedModels: [] } })
  }

  private async edit(props: {
    scope: AiPlatformScope
    provider: PlatformAiProvider
    plan: AiPlatformEntryEdits
  }): Promise<void> {
    const userId = credentialOwnerOf(props.scope)
    const provider = platformAiProviders.parse(props.provider)
    await db.transaction(async (tx) => {
      await platformAiCatalogEntryRepository.lockOwner(userId, tx)
      const before = await this.listProvider({ userId, provider }, tx)
      const credential =
        await platformAiCredentialRepository.findByOwnerProvider(
          { userId, provider },
          tx,
        )
      assertModelsRemovable(props.plan.removedModels, credential)
      const after = planEntryEdits(before, props.plan)
      await this.applyEntryEdits(
        { userId, provider, plan: props.plan, after },
        tx,
      )
    })
    await this.invalidateCacheTags(platformAiCredentialCacheTag(userId))
  }
  /**
   * The owner's entries, every provider, cached per owner. The read path of
   * the runtime and the workspace status; the admin screens read uncached via
   * `listForScope`.
   */
  entriesForOwner(
    userId: PlatformAiCatalogEntryOwner,
  ): Promise<PlatformAiCatalogEntry[]> {
    return withCache(
      ownerCacheKey(userId),
      async () =>
        (await platformAiCatalogEntryRepository.listByOwner(userId)).map(
          toCatalogEntry,
        ),
      { tags: [platformAiCredentialCacheTag(userId)] },
    )
  }

  /** The scope's entries, every provider, read fresh. */
  async listForScope(
    scope: AiPlatformScope,
  ): Promise<PlatformAiCatalogEntry[]> {
    return (
      await platformAiCatalogEntryRepository.listByOwner(
        credentialOwnerOf(scope),
      )
    ).map(toCatalogEntry)
  }

  /** The live entries of one provider, read fresh (inside `tx` when given). */
  async listProvider(
    props: {
      userId: PlatformAiCatalogEntryOwner
      provider: PlatformAiProvider
    },
    tx?: DatabaseClient,
  ): Promise<PlatformAiCatalogEntry[]> {
    return (
      await platformAiCatalogEntryRepository.listByOwnerProvider(props, tx)
    ).map(toCatalogEntry)
  }

  /** Adds one model by hand. Embedding models come from the suggestions only. */
  async add(props: {
    scope: AiPlatformScope
    provider: PlatformAiProvider
    input: AiPlatformModelInput
  }): Promise<PlatformAiCatalogEntry> {
    const input = aiPlatformModelInputSchema.parse(props.input)
    if (input.capabilities.includes("embedding")) {
      refuse("An embedding model can only be added from the suggestions")
    }
    const [added] = await this.addEntries({
      scope: props.scope,
      provider: props.provider,
      inputs: [input],
    })
    if (!added) {
      refuse(`${input.model} already exists`)
    }
    return added as PlatformAiCatalogEntry
  }

  /**
   * Adds the chosen suggestions after the provider's current models. A model
   * the owner already has is skipped; one deleted earlier is restored.
   */
  async addSuggested(props: {
    scope: AiPlatformScope
    provider: PlatformAiProvider
    models: string[]
  }): Promise<PlatformAiCatalogEntry[]> {
    const provider = platformAiProviders.parse(props.provider)
    const models = z
      .array(platformAiModelIdSchema)
      .min(1)
      .max(PLATFORM_AI_MODELS_MAX)
      .parse(props.models)
    const suggestions = platformAiSuggestedModels[provider]
    if (
      models.some(
        (model) => !suggestions.some((entry) => entry.model === model),
      )
    ) {
      refuse("Unknown model suggestion")
    }
    const inputs = suggestions
      .filter((entry) => models.includes(entry.model))
      .map((suggestion) => aiPlatformModelInputSchema.parse(suggestion))
    return await this.addEntries({
      scope: props.scope,
      provider: props.provider,
      inputs,
    })
  }

  private async addEntries(props: {
    scope: AiPlatformScope
    provider: PlatformAiProvider
    inputs: z.output<typeof aiPlatformModelInputSchema>[]
  }): Promise<PlatformAiCatalogEntry[]> {
    const userId = credentialOwnerOf(props.scope)
    const provider = platformAiProviders.parse(props.provider)
    const unique = [
      ...new Map(props.inputs.map((input) => [input.model, input])).values(),
    ]
    for (const input of unique) {
      assertEmbeddingEntry(provider, input)
    }
    const added = await db.transaction(async (tx) => {
      await platformAiCatalogEntryRepository.lockOwner(userId, tx)
      const existing =
        await platformAiCatalogEntryRepository.listByOwnerProvider(
          { userId, provider },
          tx,
        )
      const fresh = unique.filter(
        (input) => !existing.some((entry) => entry.modelKey === input.model),
      )
      if (existing.length + fresh.length > PLATFORM_AI_MODELS_MAX) {
        refuse(`A provider can list at most ${PLATFORM_AI_MODELS_MAX} models`)
      }
      const entries: PlatformAiCatalogEntryInput[] = fresh.map((input) => ({
        provider,
        model: input.model,
        name: input.name,
        providerModel: input.providerModel,
        capabilities: input.capabilities as PlatformAiCapability[],
        suggestedDefaultFor:
          input.suggestedDefaultFor as PlatformAiCapability[],
        retiresAt: input.retiresAt,
      }))
      const startPosition =
        existing.reduce((max, entry) => Math.max(max, entry.position), -1) + 1
      return await platformAiCatalogEntryRepository.insertMany(
        { userId, entries, startPosition },
        tx,
      )
    })
    await this.invalidateCacheTags(platformAiCredentialCacheTag(userId))
    return added.map(toCatalogEntry)
  }

  /**
   * Writes `plan` (already validated with `planEntryEdits`) inside the
   * caller's transaction: new names and keys, the order, and the deletions.
   * The caller drops the cache after commit.
   */
  async applyEntryEdits(
    props: {
      userId: PlatformAiCatalogEntryOwner
      provider: PlatformAiProvider
      plan: AiPlatformEntryEdits
      after: readonly PlatformAiCatalogEntry[]
    },
    tx: DatabaseClient,
  ): Promise<void> {
    const { userId, provider, plan, after } = props
    await platformAiCatalogEntryRepository.softDelete(
      { userId, provider, models: plan.removedModels },
      tx,
    )
    for (const edit of plan.edits) {
      await platformAiCatalogEntryRepository.updateIdentity(
        { userId, provider, ...edit },
        tx,
      )
    }
    await platformAiCatalogEntryRepository.setPositions(
      { userId, provider, order: after.map((entry) => entry.model) },
      tx,
    )
  }
}

export const aiPlatformModelService = new AiPlatformModelService()
