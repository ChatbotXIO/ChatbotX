import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  getTableColumns,
  isNotNull,
  isNull,
  type SQL,
  sql,
} from "../../client"
import type { CredentialEncrypted } from "../../partials/credential"
import type {
  PlatformAiDefaultModels,
  PlatformAiModels,
  PlatformAiProvider,
} from "../../partials/platform-ai"
import { platformAiModel, platformAiProviderModel } from "../../schema"
import type {
  PlatformAiCredentialModel,
  PlatformAiProviderModel,
} from "../../types"

/** `null` = ChatbotX (root tenant); otherwise the reseller's user id. */
export type PlatformAiCredentialOwner = string | null

type OwnerProvider = {
  userId: PlatformAiCredentialOwner
  provider: PlatformAiProvider
}

const ownerIs = (userId: PlatformAiCredentialOwner): SQL =>
  userId === null
    ? isNull(platformAiProviderModel.userId)
    : eq(platformAiProviderModel.userId, userId)

const ownerProviderIs = ({
  userId,
  provider,
}: OwnerProvider): SQL | undefined =>
  and(ownerIs(userId), eq(platformAiProviderModel.provider, provider))

const pricedModels = (enabled: boolean) => sql<PlatformAiModels>`
  coalesce(jsonb_agg(
    jsonb_build_object('model', ${platformAiModel.modelKey}, 'pricing', ${platformAiModel.pricing})
    ORDER BY ${platformAiModel.position}, ${platformAiModel.id}
  ) FILTER (WHERE ${platformAiModel.isEnabled} = ${enabled}), '[]'::jsonb)
`

// Read configuration and its prices in the same statement. Scope both sides
// explicitly so a NULL root owner never matches a reseller's rows.
const configurations = (
  tx: DatabaseClient,
  userId: PlatformAiCredentialOwner,
) =>
  tx
    .select({
      ...getTableColumns(platformAiProviderModel),
      models: pricedModels(true),
      disabledModels: pricedModels(false),
    })
    .from(platformAiProviderModel)
    .leftJoin(
      platformAiModel,
      and(
        userId === null
          ? isNull(platformAiModel.userId)
          : eq(platformAiModel.userId, userId),
        eq(platformAiModel.provider, platformAiProviderModel.provider),
        isNull(platformAiModel.deletedAt),
        isNotNull(platformAiModel.pricing),
      ),
    )
    .groupBy(platformAiProviderModel.id)

const liveModelsOf = ({ userId, provider }: OwnerProvider) =>
  and(
    userId === null
      ? isNull(platformAiModel.userId)
      : eq(platformAiModel.userId, userId),
    eq(platformAiModel.provider, provider),
    isNull(platformAiModel.deletedAt),
  )

class PlatformAiCredentialRepository {
  /** Availability probe: never load secrets or join the model/pricing catalog. */
  async findActiveProviderByOwner(
    userId: PlatformAiCredentialOwner,
    tx: DatabaseClient = db,
  ): Promise<string | undefined> {
    const [row] = await tx
      .select({ provider: platformAiProviderModel.provider })
      .from(platformAiProviderModel)
      .where(
        and(
          ownerIs(userId),
          eq(platformAiProviderModel.isActive, true),
          isNotNull(platformAiProviderModel.secret),
        ),
      )
      .limit(1)
    return row?.provider
  }

  /** The owner's active provider row, if any. */
  async findActiveByOwner(
    userId: PlatformAiCredentialOwner,
    tx: DatabaseClient = db,
  ): Promise<PlatformAiCredentialModel | undefined> {
    const [row] = await configurations(tx, userId)
      .where(and(ownerIs(userId), eq(platformAiProviderModel.isActive, true)))
      .limit(1)
    return row
  }

  async listByOwner(
    userId: PlatformAiCredentialOwner,
    tx: DatabaseClient = db,
  ): Promise<PlatformAiCredentialModel[]> {
    return await configurations(tx, userId)
      .where(ownerIs(userId))
      .orderBy(asc(platformAiProviderModel.provider))
  }

  async findByOwnerProvider(
    props: OwnerProvider,
    tx: DatabaseClient = db,
  ): Promise<PlatformAiCredentialModel | undefined> {
    const [row] = await configurations(tx, props.userId)
      .where(ownerProviderIs(props))
      .limit(1)
    return row
  }

  /**
   * Inserts the key, or replaces only its `secret` when the owner already has
   * one for this provider. Existing model prices and activation are preserved.
   */
  async upsertKey(
    props: OwnerProvider & { secret: CredentialEncrypted },
    tx: DatabaseClient = db,
  ): Promise<PlatformAiProviderModel> {
    const { userId, provider, secret } = props
    const [row] = await tx
      .insert(platformAiProviderModel)
      .values({ userId, provider, secret })
      .onConflictDoUpdate(
        userId === null
          ? {
              target: [platformAiProviderModel.provider],
              targetWhere: isNull(platformAiProviderModel.userId),
              set: { secret, updatedAt: new Date() },
            }
          : {
              target: [
                platformAiProviderModel.userId,
                platformAiProviderModel.provider,
              ],
              targetWhere: isNotNull(platformAiProviderModel.userId),
              set: { secret, updatedAt: new Date() },
            },
      )
      .returning()
    if (!row) {
      throw new Error("Failed to upsert the AI Platform credential")
    }
    return row
  }

  /**
   * Makes `provider` the owner's only active row, in one transaction: the
   * owner's rows are locked first (so two concurrent calls queue up instead of
   * both passing the one-active unique index check), every active row is
   * switched off, then the chosen one on. Returns `undefined`, changing
   * nothing, when the owner has no key for `provider`.
   */
  async setActive(
    props: OwnerProvider,
    client: DatabaseClient = db,
  ): Promise<PlatformAiProviderModel | undefined> {
    return await client.transaction(async (tx) => {
      const locked = await tx
        .select({
          id: platformAiProviderModel.id,
          provider: platformAiProviderModel.provider,
          hasKey: isNotNull(platformAiProviderModel.secret),
        })
        .from(platformAiProviderModel)
        .where(ownerIs(props.userId))
        .orderBy(asc(platformAiProviderModel.id))
        .for("update")
      if (
        !locked.some((row) => row.provider === props.provider && row.hasKey)
      ) {
        return
      }

      await tx
        .update(platformAiProviderModel)
        .set({ isActive: false, updatedAt: new Date() })
        .where(
          and(
            ownerIs(props.userId),
            eq(platformAiProviderModel.isActive, true),
          ),
        )
      const [row] = await tx
        .update(platformAiProviderModel)
        .set({ isActive: true, updatedAt: new Date() })
        .where(ownerProviderIs(props))
        .returning()
      return row
    })
  }

  /** Turn off only this provider; retain its key, models and prices. */
  async deactivate(
    props: OwnerProvider,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(platformAiProviderModel)
      .set({ isActive: false, updatedAt: new Date() })
      .where(
        and(ownerProviderIs(props), eq(platformAiProviderModel.isActive, true)),
      )
      .returning({ id: platformAiProviderModel.id })
    return rows.length > 0
  }

  /**
   * Replaces the enabled models, the prices of the switched-off ones and the
   * chosen defaults. Creates the row, with no
   * key (`secret` NULL), when the owner has none yet: prices come before the
   * key. An existing row keeps its key and `isActive`.
   */
  async saveModels(
    props: OwnerProvider & {
      models: PlatformAiModels
      disabledModels: PlatformAiModels
      defaultModels: PlatformAiDefaultModels
    },
    client: DatabaseClient = db,
  ): Promise<void> {
    const { userId, provider, models, disabledModels, defaultModels } = props
    const set = { defaultModels, updatedAt: new Date() }
    const prices = Object.fromEntries(
      [...models, ...disabledModels].map(({ model, pricing }) => [
        model,
        pricing,
      ]),
    )
    const enabled = models.map(({ model }) => model)
    await client.transaction(async (tx) => {
      await tx
        .insert(platformAiProviderModel)
        .values({ userId, provider, defaultModels })
        .onConflictDoUpdate(
          userId === null
            ? {
                target: [platformAiProviderModel.provider],
                targetWhere: isNull(platformAiProviderModel.userId),
                set,
              }
            : {
                target: [
                  platformAiProviderModel.userId,
                  platformAiProviderModel.provider,
                ],
                targetWhere: isNotNull(platformAiProviderModel.userId),
                set,
              },
        )

      // Replace the entire price list in one update. Missing keys clear both
      // the previous price and enablement, including a cleared disabled price.
      const rows = await tx
        .update(platformAiModel)
        .set({
          pricing: sql`${JSON.stringify(prices)}::jsonb -> ${platformAiModel.modelKey}`,
          isEnabled: sql`${JSON.stringify(enabled)}::jsonb ? ${platformAiModel.modelKey}`,
          updatedAt: new Date(),
        })
        .where(liveModelsOf(props))
        .returning({ model: platformAiModel.modelKey })
      const catalog = new Set(rows.map(({ model }) => model))
      if (Object.keys(prices).some((model) => !catalog.has(model))) {
        throw new Error("Cannot price an unknown AI Platform model")
      }
    })
  }

  /**
   * Key rotation: one page of rows (id, owner, provider, `secret`) after
   * `afterId`, keyset-paginated by id.
   */
  async listSecretsAfter(
    input: { afterId: string | null; limit: number },
    tx: DatabaseClient = db,
  ): Promise<
    Pick<PlatformAiProviderModel, "id" | "userId" | "provider" | "secret">[]
  > {
    return await tx
      .select({
        id: platformAiProviderModel.id,
        userId: platformAiProviderModel.userId,
        provider: platformAiProviderModel.provider,
        secret: platformAiProviderModel.secret,
      })
      .from(platformAiProviderModel)
      .where(
        and(
          // Rows saved with prices only have no key to rotate.
          isNotNull(platformAiProviderModel.secret),
          input.afterId === null
            ? undefined
            : sql`${platformAiProviderModel.id} > ${input.afterId}::bigint`,
        ),
      )
      .orderBy(asc(platformAiProviderModel.id))
      .limit(input.limit)
  }

  /**
   * Key rotation: replaces `secret` only while it is still `expectedSecret`,
   * so a key saved meanwhile is never overwritten. `false` = it changed.
   */
  async replaceSecretIfUnchanged(
    input: {
      id: string
      expectedSecret: CredentialEncrypted
      secret: CredentialEncrypted
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(platformAiProviderModel)
      .set({ secret: input.secret })
      .where(
        and(
          eq(platformAiProviderModel.id, input.id),
          sql`${platformAiProviderModel.secret} = ${JSON.stringify(input.expectedSecret)}::jsonb`,
        ),
      )
      .returning({ id: platformAiProviderModel.id })
    return rows.length > 0
  }

  /** Compare the encrypted value too: background key rotation does not lock the owner. */
  async remove(
    props: OwnerProvider & {
      expectedSecret: CredentialEncrypted
      expectedActive: boolean
    },
    tx: DatabaseClient = db,
  ): Promise<PlatformAiProviderModel | undefined> {
    const [row] = await tx
      .update(platformAiProviderModel)
      .set({ secret: null, isActive: false, updatedAt: new Date() })
      .where(
        and(
          ownerProviderIs(props),
          eq(platformAiProviderModel.isActive, props.expectedActive),
          sql`${platformAiProviderModel.secret} = ${JSON.stringify(props.expectedSecret)}::jsonb`,
        ),
      )
      .returning()
    return row
  }
}

export const platformAiCredentialRepository =
  new PlatformAiCredentialRepository()
