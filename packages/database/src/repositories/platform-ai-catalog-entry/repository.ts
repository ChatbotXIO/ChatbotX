import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  inArray,
  isNotNull,
  isNull,
  type SQL,
  sql,
} from "../../client"
import type {
  PlatformAiCapability,
  PlatformAiProvider,
} from "../../partials/platform-ai"
import { platformAiModel } from "../../schema"
import type { PlatformAiModelRow } from "../../types"

/** `null` = ChatbotX (root tenant); otherwise the reseller's user id. */
export type PlatformAiCatalogEntryOwner = string | null

export type PlatformAiCatalogEntryInput = {
  provider: PlatformAiProvider
  model: string
  name: string
  providerModel: string
  capabilities: PlatformAiCapability[]
  suggestedDefaultFor: PlatformAiCapability[]
  retiresAt: string | null
}

const ownerIs = (userId: PlatformAiCatalogEntryOwner): SQL =>
  userId === null
    ? isNull(platformAiModel.userId)
    : eq(platformAiModel.userId, userId)

const live = (): SQL => isNull(platformAiModel.deletedAt)

/**
 * SQL access to `PlatformAiModel`. Every method names its owner
 * (`userId`, `null` = ChatbotX); there is no "reseller, else ChatbotX"
 * fallback. Deleted rows are hidden from reads and come back when the same
 * model id is added again. No caching and no cache invalidation in this layer.
 */
class PlatformAiCatalogEntryRepository {
  /** Serialize configuration writes, including when the owner has no rows yet. */
  async lockOwner(
    userId: PlatformAiCatalogEntryOwner,
    tx: DatabaseClient,
  ): Promise<void> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ai-platform:${userId ?? "platform"}`}, 0))`,
    )
  }

  /** Consume default suggestions on first enable, even if a default already exists. */
  async consumeSuggestedDefaults(
    props: {
      userId: PlatformAiCatalogEntryOwner
      provider: PlatformAiProvider
      models: string[]
    },
    tx: DatabaseClient,
  ): Promise<void> {
    if (props.models.length === 0) {
      return
    }
    await tx
      .update(platformAiModel)
      .set({ suggestedDefaultFor: [], updatedAt: new Date() })
      .where(
        and(
          ownerIs(props.userId),
          eq(platformAiModel.provider, props.provider),
          inArray(platformAiModel.modelKey, props.models),
          live(),
        ),
      )
  }

  /** The owner's live entries, every provider, in display order. */
  async listByOwner(
    userId: PlatformAiCatalogEntryOwner,
    tx: DatabaseClient = db,
  ): Promise<PlatformAiModelRow[]> {
    return await tx
      .select()
      .from(platformAiModel)
      .where(and(ownerIs(userId), live()))
      .orderBy(
        asc(platformAiModel.provider),
        asc(platformAiModel.position),
        asc(platformAiModel.id),
      )
  }

  async listByOwnerProvider(
    props: {
      userId: PlatformAiCatalogEntryOwner
      provider: PlatformAiProvider
    },
    tx: DatabaseClient = db,
  ): Promise<PlatformAiModelRow[]> {
    return await tx
      .select()
      .from(platformAiModel)
      .where(
        and(
          ownerIs(props.userId),
          eq(platformAiModel.provider, props.provider),
          live(),
        ),
      )
      .orderBy(asc(platformAiModel.position), asc(platformAiModel.id))
  }

  /**
   * Adds entries after `startPosition` (one position each, in the given
   * order). A model id the owner already has is left as it is, unless it was
   * deleted: that row is restored with the new values. Returns the rows that
   * were added or restored.
   */
  async insertMany(
    props: {
      userId: PlatformAiCatalogEntryOwner
      entries: PlatformAiCatalogEntryInput[]
      startPosition: number
    },
    tx: DatabaseClient = db,
  ): Promise<PlatformAiModelRow[]> {
    if (props.entries.length === 0) {
      return []
    }
    const { userId } = props
    const rows: PlatformAiModelRow[] = []
    for (const [index, entry] of props.entries.entries()) {
      const position = props.startPosition + index
      const { model, providerModel, retiresAt, ...metadata } = entry
      const values = {
        ...metadata,
        userId,
        position,
        modelKey: model,
        providerModelId: providerModel,
        retirementDate: retiresAt,
      }
      const set = {
        name: entry.name,
        providerModelId: providerModel,
        capabilities: entry.capabilities,
        // Keep first-enable eligibility across deletion and restoration.
        retirementDate: retiresAt,
        position,
        deletedAt: null,
        updatedAt: new Date(),
      }
      const setWhere = isNotNull(platformAiModel.deletedAt)
      const [row] = await tx
        .insert(platformAiModel)
        .values(values)
        .onConflictDoUpdate(
          userId === null
            ? {
                target: [platformAiModel.provider, platformAiModel.modelKey],
                targetWhere: isNull(platformAiModel.userId),
                set,
                setWhere,
              }
            : {
                target: [
                  platformAiModel.userId,
                  platformAiModel.provider,
                  platformAiModel.modelKey,
                ],
                targetWhere: isNotNull(platformAiModel.userId),
                set,
                setWhere,
              },
        )
        .returning()
      if (row) {
        rows.push(row)
      }
    }
    return rows
  }

  /** Renames an entry and changes its provider key. `false` = no live entry. */
  async updateIdentity(
    props: {
      userId: PlatformAiCatalogEntryOwner
      provider: PlatformAiProvider
      model: string
      name: string
      providerModel: string
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(platformAiModel)
      .set({
        name: props.name,
        providerModelId: props.providerModel,
        updatedAt: new Date(),
      })
      .where(
        and(
          ownerIs(props.userId),
          eq(platformAiModel.provider, props.provider),
          eq(platformAiModel.modelKey, props.model),
          live(),
        ),
      )
      .returning({ id: platformAiModel.id })
    return rows.length > 0
  }

  async setPositions(
    props: {
      userId: PlatformAiCatalogEntryOwner
      provider: PlatformAiProvider
      positions: Record<string, number>
    },
    tx: DatabaseClient = db,
  ): Promise<void> {
    const keys = Object.keys(props.positions)
    if (!keys.length) {
      return
    }
    await tx
      .update(platformAiModel)
      .set({
        position: sql`(${JSON.stringify(props.positions)}::jsonb ->> ${platformAiModel.modelKey})::integer`,
        updatedAt: new Date(),
      })
      .where(
        and(
          ownerIs(props.userId),
          eq(platformAiModel.provider, props.provider),
          live(),
          inArray(platformAiModel.modelKey, keys),
        ),
      )
  }

  /** Soft-deletes the listed models. Returns the ids that were deleted. */
  async softDelete(
    props: {
      userId: PlatformAiCatalogEntryOwner
      provider: PlatformAiProvider
      models: string[]
    },
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    if (props.models.length === 0) {
      return []
    }
    const rows = await tx
      .update(platformAiModel)
      .set({
        isEnabled: false,
        pricing: null,
        deletedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          ownerIs(props.userId),
          eq(platformAiModel.provider, props.provider),
          inArray(platformAiModel.modelKey, props.models),
          live(),
        ),
      )
      .returning({ model: platformAiModel.modelKey })
    return rows.map((row) => row.model)
  }
}

export const platformAiCatalogEntryRepository =
  new PlatformAiCatalogEntryRepository()
