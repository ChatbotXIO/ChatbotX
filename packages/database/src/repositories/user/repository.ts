import { alias } from "drizzle-orm/pg-core"
import {
  and,
  asc,
  type DatabaseClient,
  db,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  isUniqueViolationError,
  lte,
  ne,
  notExists,
  or,
  sql,
} from "../../client"
import {
  type UserConnectionAuthorization,
  type UserConnectionAuthorizations,
  userConnectionAuthorizationSchema,
} from "../../partials/connection"
import type { IntegrationType } from "../../partials/integration"
import {
  accountModel,
  customDomainModel,
  ROOT_TENANT_ID,
  tenantModel,
  userModel,
  userQuotaModel,
  workspaceMemberModel,
  workspaceModel,
} from "../../schema"
import type { UserModel } from "../../types"
import { userColumnsWithoutSecrets } from "./columns"

/** One account an email can sign in to on a white-label domain. */
export type WhitelabelAccount = {
  userId: string
  emailVerified: boolean
  /** The whitelabel, not the account's own tenant (a reseller owner is in root). */
  tenantId: string
  /** The whitelabel's active custom domain. */
  domain: string
}

/** An anonymous user with what tells an empty account from a used one. */
export type AnonymousUser = {
  id: string
  tenantId: string
  createdAt: Date
  ownedWorkspaces: number
  memberships: number
  linkedAccounts: number
  ownsTenant: boolean
  hasQuota: boolean
}

class UserRepository {
  /** The user row without the secret columns (see `userColumnsWithoutSecrets`). */
  async findById(
    userId: string,
    tx: DatabaseClient = db,
  ): Promise<UserModel | undefined> {
    return await tx.query.userModel.findFirst({
      where: { id: userId },
      columns: userColumnsWithoutSecrets,
    })
  }

  /** The names of the given users in one read (a user may have none); a user that no longer exists is simply absent. */
  async listNames(
    userIds: string[],
    tx: DatabaseClient = db,
  ): Promise<{ id: string; name: string | null }[]> {
    if (userIds.length === 0) {
      return []
    }
    return await tx.query.userModel.findMany({
      where: { id: { in: userIds } },
      columns: { id: true, name: true },
    })
  }

  /** The emails of the given users in one read; a user that no longer exists is absent. */
  async listEmails(
    userIds: string[],
    tx: DatabaseClient = db,
  ): Promise<{ id: string; email: string }[]> {
    if (userIds.length === 0) {
      return []
    }
    return await tx.query.userModel.findMany({
      where: { id: { in: userIds } },
      columns: { id: true, email: true },
    })
  }

  async findIdByEmail(
    props: { email: string; tenantId: string; id?: string },
    tx: DatabaseClient = db,
  ): Promise<{ id: string } | undefined> {
    return await tx.query.userModel.findFirst({
      where: {
        email: props.email,
        tenantId: props.tenantId,
        ...(props.id === undefined ? {} : { id: props.id }),
      },
      columns: { id: true },
    })
  }

  /**
   * The accounts of one (lowercase) email across ALL tenants, one per
   * whitelabel: its sub-accounts, plus the root-tenant account when it owns a
   * whitelabel. As when signing in on the domain itself, a sub-account hides an
   * owner with the same email. Only active tenants with an active custom
   * domain; accounts awaiting deletion are left out.
   *
   * Verified accounts come first: anyone can sign up with someone else's
   * address, and those rows must not push the real ones past `limit`.
   *
   * Pre-authentication: never return the result to a client as is.
   */
  async listWhitelabelAccountsByEmail(
    props: { email: string; limit: number },
    tx: DatabaseClient = db,
  ): Promise<WhitelabelAccount[]> {
    const subAccount = alias(userModel, "subAccount")
    return await tx
      .select({
        userId: userModel.id,
        emailVerified: userModel.emailVerified,
        tenantId: tenantModel.id,
        domain: customDomainModel.domain,
      })
      .from(userModel)
      .innerJoin(
        tenantModel,
        or(
          and(
            eq(tenantModel.id, userModel.tenantId),
            ne(tenantModel.id, ROOT_TENANT_ID),
          ),
          and(
            eq(tenantModel.ownerId, userModel.id),
            eq(userModel.tenantId, ROOT_TENANT_ID),
            notExists(
              tx
                .select({ id: subAccount.id })
                .from(subAccount)
                .where(
                  and(
                    eq(subAccount.email, props.email),
                    eq(subAccount.tenantId, tenantModel.id),
                  ),
                ),
            ),
          ),
        ),
      )
      .innerJoin(
        customDomainModel,
        eq(customDomainModel.tenantId, tenantModel.id),
      )
      .where(
        and(
          eq(userModel.email, props.email),
          isNull(userModel.deletionRequestedAt),
          eq(tenantModel.status, "active"),
          eq(customDomainModel.status, "active"),
        ),
      )
      .orderBy(desc(userModel.emailVerified), asc(userModel.id))
      .limit(props.limit)
  }

  async insertWithCredential(props: {
    email: string
    name?: string
    hashedPassword: string
    tenantId: string
  }): Promise<{ userId: string; created: boolean }> {
    try {
      const userId = await db.transaction(async (tx) => {
        const [createdUser] = await tx
          .insert(userModel)
          .values({
            email: props.email,
            name: props.name,
            emailVerified: true,
            mustChangePassword: true,
            tenantId: props.tenantId,
          })
          .returning({ id: userModel.id })

        if (!createdUser) {
          throw new Error("Failed to create user with credential")
        }

        await tx.insert(accountModel).values({
          accountId: createdUser.id,
          providerId: "credential",
          password: props.hashedPassword,
          userId: createdUser.id,
          tenantId: props.tenantId,
        })

        return createdUser.id
      })

      return { userId, created: true }
    } catch (error) {
      if (isUniqueViolationError(error)) {
        const raced = await this.findIdByEmail({
          email: props.email,
          tenantId: props.tenantId,
        })
        if (raced) {
          return { userId: raced.id, created: false }
        }
      }
      throw error
    }
  }

  async findForAccountDeletion(userId: string, tx: DatabaseClient) {
    const [user] = await tx
      .select({
        deletionRequestedAt: userModel.deletionRequestedAt,
        id: userModel.id,
        scheduledDeletionAt: userModel.scheduledDeletionAt,
        tenantId: userModel.tenantId,
      })
      .from(userModel)
      .where(eq(userModel.id, userId))
      .limit(1)
      .for("update")
    return user
  }

  async listDueForPurge(input: {
    now: Date
    limit: number
  }): Promise<string[]> {
    const rows = await db
      .select({ id: userModel.id })
      .from(userModel)
      .where(
        and(
          isNotNull(userModel.deletionRequestedAt),
          isNotNull(userModel.scheduledDeletionAt),
          lte(userModel.scheduledDeletionAt, input.now),
        ),
      )
      .orderBy(userModel.scheduledDeletionAt, userModel.id)
      .limit(input.limit)
    return rows.map((row) => row.id)
  }

  /**
   * Users of the given tenants who have not asked for deletion themselves,
   * keyset-paged by id (uses `User_tenantId_idx`). The caller passes only
   * tenants whose owner is deleting and skips the owner by id.
   */
  async listTenantSubAccountsAwaitingDeletion(
    input: { tenantIds: string[]; limit: number; afterUserId?: string },
    client: DatabaseClient = db,
  ): Promise<Array<{ userId: string; tenantId: string }>> {
    if (input.tenantIds.length === 0) {
      return []
    }
    return await client
      .select({ userId: userModel.id, tenantId: userModel.tenantId })
      .from(userModel)
      .where(
        and(
          inArray(userModel.tenantId, input.tenantIds),
          isNull(userModel.deletionRequestedAt),
          input.afterUserId ? gt(userModel.id, input.afterUserId) : undefined,
        ),
      )
      .orderBy(asc(userModel.id))
      .limit(input.limit)
  }

  /**
   * Anonymous users who have not asked for deletion, keyset-paged by id. No
   * index covers `isAnonymous`: one-off cleanup only. `userId` reads one user.
   *
   * The two joins are one-to-one (unique `ownerId` / `userId`). They must stay
   * joins: drizzle drops table names from a single-table select, which would
   * break the correlation of the counts.
   */
  async listAnonymous(
    input: { afterUserId: string | null; limit: number; userId?: string },
    client: DatabaseClient = db,
  ): Promise<AnonymousUser[]> {
    return await client
      .select({
        id: userModel.id,
        tenantId: userModel.tenantId,
        createdAt: userModel.createdAt,
        ownedWorkspaces: client.$count(
          workspaceModel,
          eq(workspaceModel.ownerId, userModel.id),
        ),
        memberships: client.$count(
          workspaceMemberModel,
          eq(workspaceMemberModel.userId, userModel.id),
        ),
        linkedAccounts: client.$count(
          accountModel,
          eq(accountModel.userId, userModel.id),
        ),
        ownsTenant: sql<boolean>`${tenantModel.id} IS NOT NULL`,
        hasQuota: sql<boolean>`${userQuotaModel.id} IS NOT NULL`,
      })
      .from(userModel)
      .leftJoin(tenantModel, eq(tenantModel.ownerId, userModel.id))
      .leftJoin(userQuotaModel, eq(userQuotaModel.userId, userModel.id))
      .where(
        and(
          eq(userModel.isAnonymous, true),
          input.userId ? eq(userModel.id, input.userId) : undefined,
          isNull(userModel.deletionRequestedAt),
          input.afterUserId ? gt(userModel.id, input.afterUserId) : undefined,
        ),
      )
      .orderBy(asc(userModel.id))
      .limit(input.limit)
  }

  /**
   * Stamps `billingClosedAt` on a user who asked for deletion, keeping the
   * first stamp. Returns false when the user is gone or never asked.
   */
  async markBillingClosed(
    input: {
      userId: string
      closedAt: Date
    },
    client: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await client
      .update(userModel)
      .set({
        billingClosedAt: sql`COALESCE(${userModel.billingClosedAt}, ${input.closedAt})`,
      })
      .where(
        and(
          eq(userModel.id, input.userId),
          isNotNull(userModel.deletionRequestedAt),
        ),
      )
      .returning({ id: userModel.id })
    return rows.length > 0
  }

  async markDeletionRequested(
    input: {
      userId: string
      requestedAt: Date
      scheduledDeletionAt: Date
    },
    tx: DatabaseClient,
  ): Promise<void> {
    await tx
      .update(userModel)
      .set({
        deletionRequestedAt: input.requestedAt,
        scheduledDeletionAt: input.scheduledDeletionAt,
      })
      .where(eq(userModel.id, input.userId))
  }

  async deleteIfDue(input: {
    userId: string
    now: Date
    tx: DatabaseClient
  }): Promise<boolean> {
    const rows = await input.tx
      .delete(userModel)
      .where(
        and(
          eq(userModel.id, input.userId),
          isNotNull(userModel.deletionRequestedAt),
          lte(userModel.scheduledDeletionAt, input.now),
        ),
      )
      .returning({ id: userModel.id })
    return rows.length > 0
  }

  /**
   * Stores one provider's authorization backup on the user in a single
   * statement. `jsonb_set` touches only that provider's key, so concurrent
   * writes for different providers never overwrite each other, and the guard
   * lets a write land only when the stored `capturedAt` is absent or strictly
   * older, so a slow older attempt cannot replace a newer one. `updatedAt` is
   * assigned to itself so the `$onUpdate` hook does not bump it. A user with a
   * pending account deletion is never written, so an in-flight connect cannot
   * restore a secret the deletion request just cleared. Returns
   * whether the entry was written.
   */
  async recordConnectionAuthorization(
    input: {
      userId: string
      provider: IntegrationType
      entry: UserConnectionAuthorization
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const storedCapturedAt = sql`(${userModel.connectionAuthorizations} -> ${input.provider} ->> 'capturedAt')`
    const rows = await tx
      .update(userModel)
      .set({
        connectionAuthorizations: sql`jsonb_set(
          coalesce(${userModel.connectionAuthorizations}, '{}'::jsonb),
          ARRAY[${input.provider}]::text[],
          ${JSON.stringify(input.entry)}::jsonb,
          true
        )`,
        updatedAt: userModel.updatedAt,
      })
      .where(
        and(
          eq(userModel.id, input.userId),
          isNull(userModel.deletionRequestedAt),
          sql`(${storedCapturedAt} IS NULL OR ${storedCapturedAt}::timestamptz < ${input.entry.capturedAt}::timestamptz)`,
        ),
      )
      .returning({ id: userModel.id })
    return rows.length > 0
  }

  /**
   * One provider's stored authorization entry and nothing else of the secret
   * column: the key is read inside the query, so other providers' ciphertext
   * never leaves the database. Ciphertext only; the service decrypts it.
   */
  async findConnectionAuthorization(
    input: { userId: string; provider: IntegrationType },
    tx: DatabaseClient = db,
  ): Promise<UserConnectionAuthorization | null> {
    const [row] = await tx
      .select({
        entry: sql<unknown>`(${userModel.connectionAuthorizations} -> ${input.provider})`,
      })
      .from(userModel)
      .where(eq(userModel.id, input.userId))
      .limit(1)
    return row?.entry
      ? userConnectionAuthorizationSchema.parse(row.entry)
      : null
  }

  /** Nulls the backup (account deletion). Idempotent. */
  async clearConnectionAuthorizations(
    userId: string,
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(userModel)
      .set({ connectionAuthorizations: null })
      .where(
        and(
          eq(userModel.id, userId),
          isNotNull(userModel.connectionAuthorizations),
        ),
      )
  }

  /** Keyset page (by id) of users that hold a backup. Key rotation only. */
  async listConnectionAuthorizationsAfter(
    input: { afterId: string | null; limit: number },
    tx: DatabaseClient = db,
  ): Promise<
    Array<{
      id: string
      connectionAuthorizations: UserConnectionAuthorizations
    }>
  > {
    const rows = await tx
      .select({
        id: userModel.id,
        connectionAuthorizations: userModel.connectionAuthorizations,
      })
      .from(userModel)
      .where(
        and(
          isNotNull(userModel.connectionAuthorizations),
          input.afterId ? gt(userModel.id, input.afterId) : undefined,
        ),
      )
      .orderBy(userModel.id)
      .limit(input.limit)
    // The `isNotNull` filter above guarantees a value; the fallback only
    // narrows the type, so the page stays the raw keyset page.
    return rows.map((row) => ({
      id: row.id,
      connectionAuthorizations: row.connectionAuthorizations ?? {},
    }))
  }

  /**
   * Swaps one provider entry's ciphertext, only while the stored entry is still
   * the one that was read (same `capturedAt` and ciphertext). A newer write
   * that landed meanwhile is already under the active key and is left alone.
   * `updatedAt` is untouched.
   */
  async replaceConnectionAuthorizationCiphertext(
    input: {
      userId: string
      provider: IntegrationType
      expected: UserConnectionAuthorization
      encryptedAuth: UserConnectionAuthorization["encryptedAuth"]
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const stored = sql`(${userModel.connectionAuthorizations} -> ${input.provider})`
    const rows = await tx
      .update(userModel)
      .set({
        connectionAuthorizations: sql`jsonb_set(
          ${userModel.connectionAuthorizations},
          ARRAY[${input.provider}, 'encryptedAuth']::text[],
          ${JSON.stringify(input.encryptedAuth)}::jsonb,
          false
        )`,
        updatedAt: userModel.updatedAt,
      })
      .where(
        and(
          eq(userModel.id, input.userId),
          sql`${stored} ->> 'capturedAt' = ${input.expected.capturedAt}`,
          sql`${stored} -> 'encryptedAuth' = ${JSON.stringify(input.expected.encryptedAuth)}::jsonb`,
        ),
      )
      .returning({ id: userModel.id })
    return rows.length > 0
  }

  async postponePurge(
    input: { userId: string; until: Date },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(userModel)
      .set({ scheduledDeletionAt: input.until })
      .where(
        and(
          eq(userModel.id, input.userId),
          isNotNull(userModel.deletionRequestedAt),
        ),
      )
  }
}

export const userRepository = new UserRepository()
