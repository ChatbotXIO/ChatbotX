import { db } from "@chatbotx.io/database/client"
import {
  aiCreditMarkupBpsSchema,
  credentialEncryptedSchema,
  type PlatformAiCredentialSecret,
  type PlatformAiDefaultModels,
  type PlatformAiModels,
  type PlatformAiProvider,
  platformAiCredentialAadFor,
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
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import { tenantService } from "../enterprise/tenant/service"
import {
  capabilitiesOf,
  catalogFromEntries,
  firstEnableDefaults,
  retiringModelDate,
} from "./catalog"
import { resolveAiPlatformKeyOwner } from "./key-owner"
import {
  type AiPlatformModelEdit,
  aiPlatformModelEditSchema,
  aiPlatformModelService,
  assertModelsRemovable,
  planEntryEdits,
} from "./model-service"
import { resolveAiCreditMarkupBps } from "./pricing"
import { pricingBlock, supportedCapabilities } from "./pricing-policy"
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
  keyVersion: string
  modelsVersion: string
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

const keyVersionOf = (row: PlatformAiCredentialModel | undefined) =>
  sha256Hex(
    JSON.stringify([
      row?.id,
      row?.userId,
      row?.provider,
      row?.secret,
      row?.isActive,
      row?.updatedAt,
    ]),
  )

// Both sides read the same ordered projection. Exclude credentials and
// activation so a key rotation cannot invalidate a pricing draft.
export const modelsVersionOf = (
  owner: PlatformAiCredentialOwner,
  provider: PlatformAiProvider,
  row: PlatformAiCredentialModel | undefined,
  entries: readonly PlatformAiCatalogEntry[],
) =>
  sha256Hex(
    JSON.stringify([
      owner,
      provider,
      row?.models ?? [],
      row?.disabledModels ?? [],
      row?.defaultModels ?? {},
      entries,
    ]),
  )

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
 * configuration it edits.
 */
class AiPlatformCredentialService {
  /** Account UI availability for a server-resolved tenant; no reseller fallback. */
  async hasActiveProvider(tenantId: string): Promise<boolean> {
    const owner = await resolveAiPlatformKeyOwner(tenantId)
    if (!owner.ok) {
      return false
    }
    const provider =
      await platformAiCredentialRepository.findActiveProviderByOwner(
        owner.userId,
      )
    return platformAiProviders.safeParse(provider).success
  }

  /** Read keys, pricing and model aliases from one committed snapshot. */
  activeConfiguration(userId: PlatformAiCredentialOwner) {
    return db.transaction(
      async (tx) => {
        const row = await platformAiCredentialRepository.findActiveByOwner(
          userId,
          tx,
        )
        if (
          !(row?.secret && platformAiProviders.safeParse(row.provider).success)
        ) {
          return
        }
        const entries = await aiPlatformModelService.listProvider(
          { userId, provider: row.provider },
          tx,
        )
        return { row, entries }
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    )
  }

  /** Shared by the workspace status and runtime. Only the runtime decrypts the key. */
  async resolveConfiguration(workspace: { tenantId: string; ownerId: string }) {
    const tenant = await tenantService.findById(workspace.tenantId)
    if (!tenant) {
      return
    }
    const owner = await resolveAiPlatformKeyOwner(tenant)
    if (!owner.ok) {
      return
    }
    const config = await this.activeConfiguration(owner.userId)
    if (!config) {
      return
    }
    const { row, entries } = config
    const free = owner.userId !== null && workspace.ownerId === owner.userId
    return {
      row,
      entries,
      provider: row.provider,
      free,
      markupBps: resolveAiCreditMarkupBps(tenant),
      models: usableCredentialModels(row, entries, free),
      catalog: catalogFromEntries(entries),
      defaultModels: parseCredentialDefaults(row),
    }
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
      providers: await Promise.all(
        platformAiProviders.options.map(async (provider) => {
          const row = byProvider.get(provider)
          const providerEntries = entries.filter(
            (entry) => entry.provider === provider,
          )
          const byModel = new Map(
            providerEntries.map((entry) => [entry.model, entry]),
          )
          const models: PlatformAiModels = []
          const retiring: PlatformAiModels = []
          for (const priced of row ? parseCredentialModels(row) : []) {
            const entry = byModel.get(priced.model)
            if (!entry) {
              continue
            }
            if (retiringModelDate(entry.retiresAt)) {
              retiring.push(priced)
            } else {
              models.push(priced)
            }
          }
          return {
            provider,
            keyVersion: await keyVersionOf(row),
            modelsVersion: await modelsVersionOf(
              credentialOwnerOf(scope),
              provider,
              row,
              providerEntries,
            ),
            hasKey: Boolean(row?.secret),
            isActive: row?.isActive ?? false,
            models,
            pendingDisabledModels: retiring.map(({ model }) => model),
            disabledModels: row
              ? [...parseCredentialDisabledModels(row), ...retiring]
              : [],
            entries: providerEntries,
            defaultModels: row ? parseCredentialDefaults(row) : {},
            updatedAt: row?.updatedAt ?? null,
          }
        }),
      ),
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
  }

  async removeKey(props: {
    scope: AiPlatformScope
    provider: PlatformAiProvider
    expectedVersion: string
    expectedActive: boolean
  }): Promise<void> {
    const userId = credentialOwnerOf(props.scope)
    const provider = platformAiProviders.parse(props.provider)
    await db.transaction(async (tx) => {
      await platformAiCatalogEntryRepository.lockOwner(userId, tx)
      const row = await platformAiCredentialRepository.findByOwnerProvider(
        { userId, provider },
        tx,
      )
      if (!row?.secret) {
        throw new AiPlatformError("keyNotFound")
      }
      if (
        row.isActive !== props.expectedActive ||
        (await keyVersionOf(row)) !== props.expectedVersion
      ) {
        throw new AiPlatformError("configurationChanged")
      }
      const removed = await platformAiCredentialRepository.remove(
        {
          userId,
          provider,
          expectedActive: props.expectedActive,
          expectedSecret: credentialEncryptedSchema.parse(row.secret),
        },
        tx,
      )
      if (!removed) {
        throw new AiPlatformError("configurationChanged")
      }
    })
  }

  /** Deactivate the confirmed configuration without deleting its key or models. */
  async deactivateProvider(props: {
    scope: AiPlatformScope
    provider: PlatformAiProvider
    expectedVersion: string
  }): Promise<void> {
    const userId = credentialOwnerOf(props.scope)
    const provider = platformAiProviders.parse(props.provider)
    await db.transaction(async (tx) => {
      await platformAiCatalogEntryRepository.lockOwner(userId, tx)
      const row = await platformAiCredentialRepository.findByOwnerProvider(
        { userId, provider },
        tx,
      )
      if (!row?.secret) {
        throw new AiPlatformError("keyNotFound")
      }
      if (
        !row.isActive ||
        (await keyVersionOf(row)) !== props.expectedVersion
      ) {
        throw new AiPlatformError("configurationChanged")
      }
      if (
        !(await platformAiCredentialRepository.deactivate(
          { userId, provider },
          tx,
        ))
      ) {
        throw new AiPlatformError("configurationChanged")
      }
    })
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
    expectedVersion: string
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
      const storedModels = row ? parseCredentialModels(row) : []
      const previouslyEnabled = storedModels.map(({ model }) => model)
      const before = await aiPlatformModelService.listProvider(
        {
          userId,
          provider,
        },
        tx,
      )
      if (
        props.expectedVersion !==
        (await modelsVersionOf(userId, provider, row, before))
      ) {
        throw new AiPlatformError("configurationChanged")
      }
      assertModelsRemovable(plan.removedModels, row)
      const after = planEntryEdits(before, plan)
      for (const entry of after) {
        if (
          plan.edits.some((edit) => edit.model === entry.model) &&
          !supportedCapabilities(
            provider,
            entry.capabilities,
            entry.providerModel,
          )
        ) {
          throw new AiPlatformError("modelNotInCatalog")
        }
      }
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
      // A legacy price can be switched off without losing it. Enabling it
      // again always requires a price compatible with the current adapter.
      const storedPrices = new Map(
        (row
          ? [...storedModels, ...parseCredentialDisabledModels(row)]
          : []
        ).map(({ model, pricing }) => [model, pricing]),
      )
      for (const { model, pricing } of priced) {
        if (
          !enabled.has(model) &&
          JSON.stringify(storedPrices.get(model)) === JSON.stringify(pricing)
        ) {
          continue
        }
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
        { userId, provider, plan, before, after },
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
