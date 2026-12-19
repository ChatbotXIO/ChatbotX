import { db } from "@chatbotx.io/database/client"
import {
  aiCreditMarkupBpsSchema,
  credentialEncryptedSchema,
  type PlatformAiCredentialSecret,
  type PlatformAiDefaultModels,
  type PlatformAiModels,
  type PlatformAiProvider,
  platformAiCredentialAadFor,
  platformAiCredentialCacheTag,
  platformAiCredentialSecretSchema,
  platformAiDefaultModelsSchema,
  platformAiModelsSchema,
  platformAiProviders,
} from "@chatbotx.io/database/partials"
import {
  type PlatformAiCredentialOwner,
  platformAiCatalogEntryRepository,
  platformAiCredentialRepository,
} from "@chatbotx.io/database/repositories"
import type { PlatformAiCredentialModel } from "@chatbotx.io/database/types"
import { encryptUtils } from "@chatbotx.io/encryption"
import { withCache } from "@chatbotx.io/redis"
import { BaseService } from "../base.service"
import { tenantService } from "../enterprise/tenant/service"
import {
  capabilitiesOf,
  catalogFromEntries,
  firstEnableDefaults,
  retiringModelDate,
} from "./catalog"
import {
  type AiPlatformModelEdit,
  aiPlatformModelEditSchema,
  aiPlatformModelService,
  assertModelsRemovable,
  planEntryEdits,
} from "./model-service"
import { pricingBlock } from "./pricing-policy"
import { credentialOwnerOf, tenantOfScope } from "./scope"
import {
  AiPlatformError,
  type AiPlatformScope,
  type PlatformAiCatalog,
  type PlatformAiCatalogEntry,
} from "./types"

export { credentialOwnerOf, tenantOfScope } from "./scope"

/** One provider's configuration as the admin screen sees it. Never the key. */
export type AiPlatformProviderConfig = {
  provider: PlatformAiProvider
  hasKey: boolean
  isActive: boolean
  /** Enabled models and their cost prices (admin-only data). */
  models: PlatformAiModels
  /** Prices typed for models that are switched off (never used at runtime). */
  disabledModels: PlatformAiModels
  /** Retired models still enabled in storage; save their displayed OFF state before deleting. */
  pendingDisabledModels?: string[]
  /** Every model the owner lists for this provider, in display order. */
  entries: PlatformAiCatalogEntry[]
  /** The admin's chosen default model per capability. */
  defaultModels: PlatformAiDefaultModels
  updatedAt: Date | null
}

export type AiPlatformScopeConfig = {
  /** Markup in basis points (3000 = 30%). */
  markupBps: number
  providers: AiPlatformProviderConfig[]
}

const activeRowCacheKey = (userId: PlatformAiCredentialOwner): string =>
  `${platformAiCredentialCacheTag(userId)}:active:v2`

/** Enabled prices projected from live model rows. Invalid data fails closed. */
export const parseCredentialModels = (
  row: Pick<PlatformAiCredentialModel, "models">,
): PlatformAiModels => {
  const parsed = platformAiModelsSchema.safeParse(row.models)
  return parsed.success ? parsed.data : []
}

/**
 * The enabled models that can run: listed by the owner and not retired (or
 * about to be). A model the owner no longer lists has no capability, so it
 * cannot run and is not offered.
 */
export const usableCredentialModels = (
  row: PlatformAiCredentialModel,
  entries: readonly PlatformAiCatalogEntry[],
  free = false,
): PlatformAiModels => {
  const byModel = new Map(
    entries
      .filter((entry) => entry.provider === row.provider)
      .map((entry) => [entry.model, entry]),
  )
  return parseCredentialModels(row).filter(({ model, pricing }) => {
    const entry = byModel.get(model)
    return (
      entry !== undefined &&
      !retiringModelDate(entry.retiresAt) &&
      !pricingBlock(entry, pricing, free)
    )
  })
}

/** Prices kept for switched-off models, parsed; unreadable = none. */
export const parseCredentialDisabledModels = (
  row: Pick<PlatformAiCredentialModel, "disabledModels">,
): PlatformAiModels => {
  const parsed = platformAiModelsSchema.safeParse(row.disabledModels)
  return parsed.success ? parsed.data : []
}

/** Chosen defaults stored in a row, parsed; unreadable = none chosen. */
export const parseCredentialDefaults = (
  row: Pick<PlatformAiCredentialModel, "defaultModels">,
): PlatformAiDefaultModels => {
  const parsed = platformAiDefaultModelsSchema.safeParse(row.defaultModels)
  return parsed.success ? parsed.data : {}
}

/** No enabled model of `models` can chat. */
const lacksChatModel = (
  catalog: PlatformAiCatalog,
  provider: PlatformAiProvider,
  models: PlatformAiModels,
): boolean =>
  !models.some(({ model }) =>
    capabilitiesOf(catalog, provider, model).includes("chat"),
  )

/**
 * AI Platform keys, model allowlists, cost prices and markup, for ChatbotX's
 * admins and for resellers. Every method takes the scope as data resolved by
 * the caller from the session; nothing here trusts client input for whose
 * configuration it edits. Every write drops the owner's cached row.
 */
class AiPlatformCredentialService extends BaseService {
  /**
   * The owner's active credential row, raw (`secret` still encrypted), cached
   * per owner. The single read path for runtime resolution
   * (`resolvePlatformGrant`): it must call this, never the repository. The
   * plaintext key is never cached.
   */
  findActiveRowForOwner(
    userId: PlatformAiCredentialOwner,
  ): Promise<PlatformAiCredentialModel | undefined> {
    return withCache(
      activeRowCacheKey(userId),
      () => platformAiCredentialRepository.findActiveByOwner(userId),
      { tags: [platformAiCredentialCacheTag(userId)] },
    )
  }

  /** Decrypts a row's key. Throws when the blob, AAD or key does not match. */
  async decryptSecret(
    row: Pick<PlatformAiCredentialModel, "secret" | "userId" | "provider">,
  ): Promise<PlatformAiCredentialSecret> {
    const blob = credentialEncryptedSchema.parse(row.secret)
    return await encryptUtils.decryptObject(
      blob,
      platformAiCredentialSecretSchema,
      platformAiCredentialAadFor({
        userId: row.userId ?? null,
        provider: platformAiProviders.parse(row.provider),
      }),
    )
  }

  /** Every provider (configured or not), its state and models, plus the markup. */
  async listForScope(scope: AiPlatformScope): Promise<AiPlatformScopeConfig> {
    const [rows, entries, markupBps] = await Promise.all([
      platformAiCredentialRepository.listByOwner(credentialOwnerOf(scope)),
      aiPlatformModelService.listForScope(scope),
      this.getMarkup(scope),
    ])
    const byProvider = new Map(rows.map((row) => [row.provider, row]))
    return {
      markupBps,
      providers: platformAiProviders.options.map((provider) => {
        const row = byProvider.get(provider)
        const providerEntries = entries.filter(
          (entry) => entry.provider === provider,
        )
        const byModel = new Map(
          providerEntries.map((entry) => [entry.model, entry]),
        )
        const retiring = (model: string) =>
          retiringModelDate(byModel.get(model)?.retiresAt)
        return {
          provider,
          hasKey: Boolean(row?.secret),
          isActive: row?.isActive ?? false,
          models: row
            ? parseCredentialModels(row).filter(
                ({ model }) => byModel.has(model) && !retiring(model),
              )
            : [],
          pendingDisabledModels: row
            ? parseCredentialModels(row)
                .filter(({ model }) => retiring(model) !== undefined)
                .map(({ model }) => model)
            : [],
          disabledModels: row
            ? [
                ...parseCredentialDisabledModels(row),
                ...parseCredentialModels(row).filter(
                  ({ model }) => retiring(model) !== undefined,
                ),
              ]
            : [],
          entries: providerEntries,
          defaultModels: row ? parseCredentialDefaults(row) : {},
          updatedAt: row?.updatedAt ?? null,
        }
      }),
    }
  }

  /**
   * Stores (or replaces) the key for a provider, encrypted with an AAD bound
   * to owner and provider. Models and the active flag are kept.
   */
  async saveKey(props: {
    scope: AiPlatformScope
    provider: PlatformAiProvider
    apiKey: string
  }): Promise<void> {
    const userId = credentialOwnerOf(props.scope)
    const provider = platformAiProviders.parse(props.provider)
    const secret = platformAiCredentialSecretSchema.parse({
      apiKey: props.apiKey,
    })
    const encrypted = await encryptUtils.encryptObject(
      secret,
      platformAiCredentialAadFor({ userId, provider }),
    )
    await db.transaction(async (tx) => {
      await platformAiCatalogEntryRepository.lockOwner(userId, tx)
      await platformAiCredentialRepository.upsertKey(
        {
          userId,
          provider,
          secret: encrypted,
        },
        tx,
      )
    })
    await this.invalidateCacheTags(platformAiCredentialCacheTag(userId))
  }

  /** Removes provider settings and clears model enablement and prices. */
  async removeKey(props: {
    scope: AiPlatformScope
    provider: PlatformAiProvider
  }): Promise<void> {
    const userId = credentialOwnerOf(props.scope)
    const removed = await db.transaction(async (tx) => {
      await platformAiCatalogEntryRepository.lockOwner(userId, tx)
      return await platformAiCredentialRepository.remove(
        {
          userId,
          provider: platformAiProviders.parse(props.provider),
        },
        tx,
      )
    })
    if (!removed) {
      throw new AiPlatformError("keyNotFound")
    }
    await this.invalidateCacheTags(platformAiCredentialCacheTag(userId))
  }

  /**
   * Makes `provider` the scope's only active provider. Refused while it has no
   * key, or no enabled chat model (every AI Platform workspace needs one).
   */
  async setActiveProvider(props: {
    scope: AiPlatformScope
    provider: PlatformAiProvider
  }): Promise<void> {
    const userId = credentialOwnerOf(props.scope)
    const provider = platformAiProviders.parse(props.provider)
    await db.transaction(async (tx) => {
      await platformAiCatalogEntryRepository.lockOwner(userId, tx)
      const [row, entries] = await Promise.all([
        platformAiCredentialRepository.findByOwnerProvider(
          { userId, provider },
          tx,
        ),
        aiPlatformModelService.listProvider({ userId, provider }, tx),
      ])
      if (!row?.secret) {
        throw new AiPlatformError("keyNotFound")
      }
      if (
        lacksChatModel(
          catalogFromEntries(entries),
          provider,
          usableCredentialModels(row, entries),
        )
      ) {
        throw new AiPlatformError("noChatModel")
      }
      const activated = await platformAiCredentialRepository.setActive(
        {
          userId,
          provider,
        },
        tx,
      )
      if (!activated) {
        throw new AiPlatformError("keyNotFound")
      }
    })
    await this.invalidateCacheTags(platformAiCredentialCacheTag(userId))
  }

  /**
   * Replaces the enabled models, their cost prices and the chosen defaults,
   * and applies the edits to the owner's model list in the same transaction:
   * new names and provider keys, the order, and the deletions. Works before a
   * key exists (the row is created without one). Every priced model must be
   * one the owner lists; an embedding model takes an `embedding` price and no
   * other model may. A chosen default must be an enabled model of that
   * capability. The active provider must keep a chat model.
   */
  async saveModels(props: {
    scope: AiPlatformScope
    provider: PlatformAiProvider
    models: PlatformAiModels
    /** Prices of models that are switched off: kept, never enabled. */
    disabledModels?: PlatformAiModels
    defaultModels?: PlatformAiDefaultModels
    /** New name and provider key of listed models. */
    edits?: AiPlatformModelEdit[]
    /** Model ids in display order; unlisted ones follow. */
    order?: string[]
    /** Models to delete from the list. They cannot be enabled. */
    removedModels?: string[]
  }): Promise<void> {
    const userId = credentialOwnerOf(props.scope)
    const provider = platformAiProviders.parse(props.provider)
    const models = platformAiModelsSchema.parse(props.models)
    const disabledModels = platformAiModelsSchema.parse(
      props.disabledModels ?? [],
    )
    const preferred = platformAiDefaultModelsSchema.parse(
      props.defaultModels ?? {},
    )
    const plan = {
      edits: (props.edits ?? []).map((edit) =>
        aiPlatformModelEditSchema.parse(edit),
      ),
      order: props.order ?? [],
      removedModels: props.removedModels ?? [],
    }
    await db.transaction(async (tx) => {
      await platformAiCatalogEntryRepository.lockOwner(userId, tx)
      const row = await platformAiCredentialRepository.findByOwnerProvider(
        {
          userId,
          provider,
        },
        tx,
      )
      const previouslyEnabled = row
        ? parseCredentialModels(row).map(({ model }) => model)
        : []
      assertModelsRemovable(plan.removedModels, row)
      const before = await aiPlatformModelService.listProvider(
        {
          userId,
          provider,
        },
        tx,
      )
      const after = planEntryEdits(before, plan)
      const catalog = catalogFromEntries(after)
      const defaultModels = firstEnableDefaults({
        entries: after,
        enabledModels: models.map(({ model }) => model),
        previouslyEnabled,
        preferred,
      })
      const entryOf = new Map(after.map((entry) => [entry.model, entry]))

      const priced = [...models, ...disabledModels]
      for (const { model } of priced) {
        if (plan.removedModels.includes(model)) {
          throw new AiPlatformError(
            "modelNotInCatalog",
            "A removed model cannot have an enabled or disabled price",
          )
        }
      }
      if (
        models.some(({ model }) =>
          retiringModelDate(entryOf.get(model)?.retiresAt),
        )
      ) {
        throw new AiPlatformError(
          "modelNotInCatalog",
          "A selected model is retired or retires within 30 days",
        )
      }
      const enabled = new Set(models.map(({ model }) => model))
      for (const [capability, model] of Object.entries(defaultModels)) {
        if (
          !(
            enabled.has(model) &&
            capabilitiesOf(catalog, provider, model).some(
              (own) => own === capability,
            )
          )
        ) {
          throw new AiPlatformError(
            "modelNotInCatalog",
            `${model} cannot be the default ${capability} model`,
          )
        }
      }
      if (disabledModels.some(({ model }) => enabled.has(model))) {
        throw new AiPlatformError(
          "modelNotInCatalog",
          "A model cannot be both enabled and switched off",
        )
      }
      for (const { model, pricing } of priced) {
        const capabilities = capabilitiesOf(catalog, provider, model)
        if (capabilities.length === 0) {
          throw new AiPlatformError(
            "modelNotInCatalog",
            `${model} is not an AI Platform model of ${provider}`,
          )
        }
        const entry = entryOf.get(model)
        const blocked = entry && pricingBlock(entry, pricing)
        if (
          blocked &&
          (blocked !== "embeddingUsage" || userId === null) &&
          (enabled.has(model) ||
            blocked === "wrongUnit" ||
            blocked === "modelReview")
        ) {
          throw new AiPlatformError("modelNotInCatalog", `${model} ${blocked}`)
        }
      }

      if (row?.isActive && lacksChatModel(catalog, provider, models)) {
        throw new AiPlatformError("noChatModel")
      }
      await aiPlatformModelService.applyEntryEdits(
        { userId, provider, plan, after },
        tx,
      )
      await platformAiCatalogEntryRepository.consumeSuggestedDefaults(
        { userId, provider, models: models.map(({ model }) => model) },
        tx,
      )
      await platformAiCredentialRepository.saveModels(
        { userId, provider, models, disabledModels, defaultModels },
        tx,
      )
    })
    await this.invalidateCacheTags(platformAiCredentialCacheTag(userId))
  }

  /** The scope's markup in basis points. */
  async getMarkup(scope: AiPlatformScope): Promise<number> {
    const tenant = await tenantService.findById(tenantOfScope(scope))
    if (!tenant) {
      throw new AiPlatformError("tenantNotFound")
    }
    return tenant.aiCreditMarkupBps
  }

  /** Sets the scope's markup (basis points, 0–`AI_CREDIT_MARKUP_BPS_MAX`). */
  async setMarkup(props: {
    scope: AiPlatformScope
    markupBps: number
  }): Promise<void> {
    const markupBps = aiCreditMarkupBpsSchema.parse(props.markupBps)
    const updated = await tenantService.setAiCreditMarkup(
      tenantOfScope(props.scope),
      markupBps,
    )
    if (!updated) {
      throw new AiPlatformError("tenantNotFound")
    }
  }
}

export const aiPlatformCredentialService = new AiPlatformCredentialService()
