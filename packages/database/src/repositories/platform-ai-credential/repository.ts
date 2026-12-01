import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  gt,
  isNotNull,
  isNull,
  sql,
} from "../../client"
import type { CredentialEncrypted } from "../../partials/credential"
import type {
  AiPlatformCredentialKind,
  AiPlatformCredentialProvider,
} from "../../partials/platform-ai-credential"
import type { PlatformAiPolicyRow } from "../../partials/platform-ai-policy"
import { platformAiCredentialModel } from "../../schema"
import type { PlatformAiCredentialModel } from "../../types"
import { platformAiModelPolicyRepository } from "../platform-ai-model-policy/repository"

type Slot = {
  kind: AiPlatformCredentialKind
  provider: AiPlatformCredentialProvider
}

type UpsertValues = Slot & {
  enabled: boolean
  secret: CredentialEncrypted
  tx?: DatabaseClient
}

/**
 * Scoped access to `PlatformAiCredential`. Every method names its scope:
 * `*Platform` touches only `userId IS NULL` rows, `*ForOwner` only the given
 * owner's rows. There is deliberately no "owner, else platform" fallback.
 */
class PlatformAiCredentialRepository {
  async findPlatform(
    props: Slot & { tx?: DatabaseClient },
  ): Promise<PlatformAiCredentialModel | undefined> {
    const { kind, provider, tx = db } = props
    const [row] = await tx
      .select()
      .from(platformAiCredentialModel)
      .where(
        and(
          isNull(platformAiCredentialModel.userId),
          eq(platformAiCredentialModel.kind, kind),
          eq(platformAiCredentialModel.provider, provider),
        ),
      )
      .limit(1)
    return row
  }

  async listPlatform(
    props: { kind?: AiPlatformCredentialKind; tx?: DatabaseClient } = {},
  ): Promise<PlatformAiCredentialModel[]> {
    const { kind, tx = db } = props
    return await tx
      .select()
      .from(platformAiCredentialModel)
      .where(
        and(
          isNull(platformAiCredentialModel.userId),
          kind ? eq(platformAiCredentialModel.kind, kind) : undefined,
        ),
      )
      .orderBy(asc(platformAiCredentialModel.id))
  }

  async findForOwner(
    props: Slot & { userId: string; tx?: DatabaseClient },
  ): Promise<PlatformAiCredentialModel | undefined> {
    const { userId, kind, provider, tx = db } = props
    const [row] = await tx
      .select()
      .from(platformAiCredentialModel)
      .where(
        and(
          eq(platformAiCredentialModel.userId, userId),
          eq(platformAiCredentialModel.kind, kind),
          eq(platformAiCredentialModel.provider, provider),
        ),
      )
      .limit(1)
    return row
  }

  async listForOwner(props: {
    userId: string
    kind?: AiPlatformCredentialKind
    tx?: DatabaseClient
  }): Promise<PlatformAiCredentialModel[]> {
    const { userId, kind, tx = db } = props
    return await tx
      .select()
      .from(platformAiCredentialModel)
      .where(
        and(
          eq(platformAiCredentialModel.userId, userId),
          kind ? eq(platformAiCredentialModel.kind, kind) : undefined,
        ),
      )
      .orderBy(asc(platformAiCredentialModel.id))
  }

  /** Upsert matching the platform partial unique index exactly. */
  async upsertPlatform(values: UpsertValues): Promise<{ id: string }> {
    const { kind, provider, enabled, secret, tx = db } = values
    const [row] = await tx
      .insert(platformAiCredentialModel)
      .values({ userId: null, kind, provider, enabled, secret })
      .onConflictDoUpdate({
        target: [
          platformAiCredentialModel.kind,
          platformAiCredentialModel.provider,
        ],
        targetWhere: isNull(platformAiCredentialModel.userId),
        set: { enabled, secret, updatedAt: new Date() },
      })
      .returning({ id: platformAiCredentialModel.id })
    if (!row) {
      throw new Error("Failed to upsert platform AI credential")
    }
    return row
  }

  /** Upsert matching the owner partial unique index exactly. */
  async upsertForOwner(
    values: UpsertValues & { userId: string },
  ): Promise<{ id: string }> {
    const { userId, kind, provider, enabled, secret, tx = db } = values
    const [row] = await tx
      .insert(platformAiCredentialModel)
      .values({ userId, kind, provider, enabled, secret })
      .onConflictDoUpdate({
        target: [
          platformAiCredentialModel.userId,
          platformAiCredentialModel.kind,
          platformAiCredentialModel.provider,
        ],
        targetWhere: isNotNull(platformAiCredentialModel.userId),
        set: { enabled, secret, updatedAt: new Date() },
      })
      .returning({ id: platformAiCredentialModel.id })
    if (!row) {
      throw new Error("Failed to upsert owner AI credential")
    }
    return row
  }

  /**
   * Saves the key (switch + secret) and replaces its whole model policy in ONE
   * transaction, so a key is never stored on without the models it needs. The
   * credential upsert takes the row lock; the policy replace runs under it.
   * Returns the previous policy for the audit diff.
   */
  async saveWithPolicy(
    values: Omit<UpsertValues, "tx"> & {
      userId?: string
      rows: PlatformAiPolicyRow[]
    },
  ): Promise<{ id: string; previous: PlatformAiPolicyRow[] }> {
    const { userId, rows, ...credential } = values
    return await db.transaction(async (tx) => {
      const saved = userId
        ? await this.upsertForOwner({ ...credential, userId, tx })
        : await this.upsertPlatform({ ...credential, tx })
      const previous = await platformAiModelPolicyRepository.replaceInTx({
        tx,
        credentialId: saved.id,
        rows,
      })
      return { id: saved.id, previous }
    })
  }

  /** Returns the removed row's `id` (its policy rows cascade with it). */
  async removePlatform(
    props: Slot & { tx?: DatabaseClient },
  ): Promise<string | undefined> {
    const { kind, provider, tx = db } = props
    const rows = await tx
      .delete(platformAiCredentialModel)
      .where(
        and(
          isNull(platformAiCredentialModel.userId),
          eq(platformAiCredentialModel.kind, kind),
          eq(platformAiCredentialModel.provider, provider),
        ),
      )
      .returning({ id: platformAiCredentialModel.id })
    return rows[0]?.id
  }

  /** Returns the removed row's `id` (its policy rows cascade with it). */
  async removeForOwner(
    props: Slot & { userId: string; tx?: DatabaseClient },
  ): Promise<string | undefined> {
    const { userId, kind, provider, tx = db } = props
    const rows = await tx
      .delete(platformAiCredentialModel)
      .where(
        and(
          eq(platformAiCredentialModel.userId, userId),
          eq(platformAiCredentialModel.kind, kind),
          eq(platformAiCredentialModel.provider, provider),
        ),
      )
      .returning({ id: platformAiCredentialModel.id })
    return rows[0]?.id
  }

  // ─── Encryption key rotation ───────────────────────────────────────────────

  /** Keyset page of every row (all scopes), for `rotate-encryption-key`. */
  async listPageForRotation(props: {
    afterId: string | null
    limit: number
    tx?: DatabaseClient
  }): Promise<
    Pick<
      PlatformAiCredentialModel,
      "id" | "userId" | "kind" | "provider" | "secret"
    >[]
  > {
    const { afterId, limit, tx = db } = props
    return await tx
      .select({
        id: platformAiCredentialModel.id,
        userId: platformAiCredentialModel.userId,
        kind: platformAiCredentialModel.kind,
        provider: platformAiCredentialModel.provider,
        secret: platformAiCredentialModel.secret,
      })
      .from(platformAiCredentialModel)
      .where(afterId ? gt(platformAiCredentialModel.id, afterId) : undefined)
      .orderBy(asc(platformAiCredentialModel.id))
      .limit(limit)
  }

  /**
   * Compare-and-swap the encrypted secret: writes only when the row still
   * holds `previousSecret`, so an admin save between read and write is never
   * overwritten. Returns whether a row was updated.
   */
  async swapSecret(props: {
    id: string
    previousSecret: CredentialEncrypted
    nextSecret: CredentialEncrypted
    tx?: DatabaseClient
  }): Promise<boolean> {
    const { id, previousSecret, nextSecret, tx = db } = props
    const rows = await tx
      .update(platformAiCredentialModel)
      .set({ secret: nextSecret })
      .where(
        and(
          eq(platformAiCredentialModel.id, id),
          sql`${platformAiCredentialModel.secret} = ${JSON.stringify(previousSecret)}::jsonb`,
        ),
      )
      .returning({ id: platformAiCredentialModel.id })
    return rows.length > 0
  }
}

export const platformAiCredentialRepository =
  new PlatformAiCredentialRepository()
