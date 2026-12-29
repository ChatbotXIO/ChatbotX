import type { AnyColumn } from "drizzle-orm"
import {
  and,
  type DatabaseClient,
  db,
  desc,
  eq,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from "../../client"
import { CONNECT_LINK_BUNDLE_UNBOUND_GRACE_MS } from "../../partials/connect-link"
import { connectLinkModel, workspaceMemberModel } from "../../schema"
import type { ConnectLinkModel } from "../../types"

/**
 * A link is claimable while it is neither revoked, consumed nor expired, and
 * its expiry has not been recorded (the expiry callback is owed from then on,
 * so the link must not also complete). `clock_timestamp()` rather than `now()`:
 * `now()` is the transaction start, which would let a long transaction claim a
 * link that expired while it ran. A
 * session can only be bound while the link has no active session
 * (`activeSessionId` is cleared by the service when a session fails).
 */
export const claimableLink = () =>
  sql`${connectLinkModel.revokedAt} IS NULL AND ${connectLinkModel.consumedAt} IS NULL AND ${connectLinkModel.expiredRecordedAt} IS NULL AND ${connectLinkModel.expiresAt} > clock_timestamp()`

/**
 * An attempt of a standing link is created at `createdAt` and must be bound to a
 * session within the start-up grace; past it, it holds no slot and cannot bind.
 */
export const createdWithinStartGrace = (at: SQL = sql`clock_timestamp()`) =>
  sql`${connectLinkModel.createdAt} > ${at} - make_interval(secs => ${CONNECT_LINK_BUNDLE_UNBOUND_GRACE_MS / 1000})`

/**
 * Links a person issued without being a member of the workspace: only a
 * platform-support session (a synthetic membership, never a row) can do that.
 * Takes the issuer columns of whichever link table it filters.
 */
export const issuedWithoutMembership = (columns: {
  workspaceId: AnyColumn
  issuerUserId: AnyColumn
}) =>
  sql`${columns.issuerUserId} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${workspaceMemberModel} WHERE ${workspaceMemberModel.workspaceId} = ${columns.workspaceId} AND ${workspaceMemberModel.userId} = ${columns.issuerUserId})`

const revokeClaimableWhere = async (
  issuer: SQL | undefined,
  tx: DatabaseClient,
): Promise<number> => {
  const rows = await tx
    .update(connectLinkModel)
    .set({
      revokedAt: sql`now()`,
      activeSessionId: null,
      activeBrowserNonceHash: null,
    })
    .where(and(issuer, claimableLink()))
    .returning({ id: connectLinkModel.id })
  return rows.length
}

export const connectLinkRepository = {
  async insert(
    values: typeof connectLinkModel.$inferInsert,
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkModel> {
    const [row] = await tx.insert(connectLinkModel).values(values).returning()
    return row
  },

  /**
   * An attempt of a standing link. `createdAt` is the database clock at the
   * insert, not the transaction start (`now()`): the bundle and issuer locks
   * taken before it can be slow, and the start-up grace must not run out
   * while the visitor waits for the attempt.
   */
  async insertBundleChild(
    values: Omit<typeof connectLinkModel.$inferInsert, "createdAt">,
    tx: DatabaseClient,
  ): Promise<ConnectLinkModel> {
    const [row] = await tx
      .insert(connectLinkModel)
      .values({ ...values, createdAt: sql`clock_timestamp()` })
      .returning()
    return row
  },

  async findByTokenHash(
    input: { tokenHash: string },
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkModel | undefined> {
    return await tx.query.connectLinkModel.findFirst({
      where: { tokenHash: input.tokenHash },
    })
  },

  async findById(
    input: { id: string },
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkModel | undefined> {
    return await tx.query.connectLinkModel.findFirst({
      where: { id: input.id },
    })
  },

  async findByIdForWorkspace(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkModel | undefined> {
    return await tx.query.connectLinkModel.findFirst({
      where: {
        id: input.id,
        workspaceId: input.workspaceId,
        // Attempts of a standing link are managed through their bundle.
        bundleId: { isNull: true },
      },
    })
  },

  /**
   * Keyset page, newest first. `before` is the last id of the previous page.
   * Attempts minted by a standing bundle are not links the caller created, so
   * they are left out.
   */
  async listByWorkspace(
    input: { workspaceId: string; before?: string; limit: number },
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkModel[]> {
    return await tx
      .select()
      .from(connectLinkModel)
      .where(
        and(
          eq(connectLinkModel.workspaceId, input.workspaceId),
          isNull(connectLinkModel.bundleId),
          input.before ? lt(connectLinkModel.id, input.before) : undefined,
        ),
      )
      .orderBy(desc(connectLinkModel.id))
      .limit(input.limit)
  },

  /**
   * Revokes a legacy link that is still live (not revoked, consumed or expired).
   * Attempts of a standing link are never reachable here.
   * Returns the row, or undefined if nothing changed. An expired link keeps
   * its `expired` status so its expiry callback is still owed.
   */
  async revoke(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkModel | undefined> {
    const [row] = await tx
      .update(connectLinkModel)
      .set({
        revokedAt: sql`now()`,
        activeSessionId: null,
        activeBrowserNonceHash: null,
      })
      .where(
        and(
          eq(connectLinkModel.id, input.id),
          eq(connectLinkModel.workspaceId, input.workspaceId),
          isNull(connectLinkModel.bundleId),
          claimableLink(),
        ),
      )
      .returning()
    return row
  },

  /**
   * Atomically binds a session to the link. Succeeds only while the link is
   * claimable and has no active session. An attempt of a standing link must be
   * bound within the start-up grace of its creation: past it, it no longer
   * counts against the link's slots, so it must not become a live session.
   */
  async bindSession(
    input: {
      id: string
      sessionId: string
      browserNonceHash?: string | null
    },
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkModel | undefined> {
    const [row] = await tx
      .update(connectLinkModel)
      .set({
        activeSessionId: input.sessionId,
        activeBrowserNonceHash: input.browserNonceHash ?? null,
      })
      .where(
        and(
          eq(connectLinkModel.id, input.id),
          claimableLink(),
          isNull(connectLinkModel.activeSessionId),
          or(isNull(connectLinkModel.bundleId), createdWithinStartGrace()),
        ),
      )
      .returning()
    return row
  },

  /**
   * Clears the session binding (denied consent / failed session) so the link
   * stays retryable. The browser nonce hash is kept on purpose: the browser
   * that returns from the provider must still resolve its link to see why the
   * attempt failed. The next `bindSession` overwrites it.
   */
  async releaseSession(
    input: { id: string; sessionId: string },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(connectLinkModel)
      .set({ activeSessionId: null })
      .where(
        and(
          eq(connectLinkModel.id, input.id),
          eq(connectLinkModel.activeSessionId, input.sessionId),
          isNull(connectLinkModel.consumedAt),
        ),
      )
  },

  /**
   * Commit step: consumes the link for its active session and records the
   * result, only while still claimable. Exactly one caller can win.
   */
  async consume(
    input: {
      id: string
      sessionId: string
      resultConnectionId: string
      resultInboxId?: string | null
      resultExternalAccountId?: string | null
    },
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkModel | undefined> {
    const [row] = await tx
      .update(connectLinkModel)
      .set({
        consumedAt: sql`now()`,
        resultConnectionId: input.resultConnectionId,
        resultInboxId: input.resultInboxId ?? null,
        resultExternalAccountId: input.resultExternalAccountId ?? null,
        // Durable event: the delivery is owed from the instant the link is consumed.
        callbackNextAttemptAt: sql`CASE WHEN ${connectLinkModel.callbackUrl} IS NULL THEN NULL ELSE now() END`,
      })
      .where(
        and(
          eq(connectLinkModel.id, input.id),
          eq(connectLinkModel.activeSessionId, input.sessionId),
          claimableLink(),
        ),
      )
      .returning()
    return row
  },

  /** Legacy links past their deadline whose expiry has not been recorded yet. */
  async listExpiredUnrecorded(
    input: { limit: number },
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkModel[]> {
    return await tx
      .select()
      .from(connectLinkModel)
      .where(
        and(
          // Attempts of a standing link have no callback to owe.
          isNull(connectLinkModel.bundleId),
          isNull(connectLinkModel.expiredRecordedAt),
          isNull(connectLinkModel.consumedAt),
          isNull(connectLinkModel.revokedAt),
          sql`${connectLinkModel.expiresAt} <= now()`,
        ),
      )
      .orderBy(connectLinkModel.expiresAt)
      .limit(input.limit)
  },

  /** Records expiry once; false when another worker already did. */
  async recordExpiry(
    input: { id: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(connectLinkModel)
      .set({
        expiredRecordedAt: sql`now()`,
        callbackNextAttemptAt: sql`CASE WHEN ${connectLinkModel.callbackUrl} IS NULL THEN NULL ELSE now() END`,
      })
      .where(
        and(
          eq(connectLinkModel.id, input.id),
          isNull(connectLinkModel.bundleId),
          isNull(connectLinkModel.expiredRecordedAt),
          isNull(connectLinkModel.consumedAt),
          isNull(connectLinkModel.revokedAt),
        ),
      )
      .returning({ id: connectLinkModel.id })
    return rows.length > 0
  },

  /**
   * Claims up to `limit` links owed a callback: rows are locked with SKIP
   * LOCKED and their next attempt pushed out by `leaseSeconds`, so concurrent
   * scanners never deliver the same event twice at the same time.
   */
  async claimDueCallbacks(
    input: { limit: number; leaseSeconds: number },
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkModel[]> {
    const result = await tx.execute<Record<string, unknown>>(sql`
      UPDATE "ConnectLink" SET "callbackNextAttemptAt" = now() + make_interval(secs => ${input.leaseSeconds})
      WHERE "id" IN (
        SELECT "id" FROM "ConnectLink"
        WHERE "callbackUrl" IS NOT NULL
          AND "callbackDeliveredAt" IS NULL
          AND "callbackGaveUpAt" IS NULL
          AND "callbackNextAttemptAt" <= now()
        ORDER BY "callbackNextAttemptAt"
        LIMIT ${input.limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "id"
    `)
    const ids = result.rows.map((row) => String(row.id))
    if (ids.length === 0) {
      return []
    }
    return await tx.query.connectLinkModel.findMany({
      where: { id: { in: ids } },
    })
  },

  async markCallbackDelivered(
    input: { id: string },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(connectLinkModel)
      .set({ callbackDeliveredAt: sql`now()`, callbackLastError: null })
      .where(eq(connectLinkModel.id, input.id))
  },

  /** Records a failed attempt; gives up (no further retries) once `giveUp` is set. */
  async recordCallbackFailure(
    input: {
      id: string
      retryInSeconds: number
      giveUp: boolean
      error: string
    },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(connectLinkModel)
      .set({
        callbackAttempts: sql`${connectLinkModel.callbackAttempts} + 1`,
        callbackNextAttemptAt: sql`now() + make_interval(secs => ${input.retryInSeconds})`,
        callbackGaveUpAt: input.giveUp ? sql`now()` : null,
        callbackLastError: input.error,
      })
      .where(eq(connectLinkModel.id, input.id))
  },

  /** Deletes finished links older than `olderThanDays`; bounded per call. */
  async purgeFinished(
    input: { olderThanDays: number; limit: number },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const result = await tx.execute<Record<string, unknown>>(sql`
      DELETE FROM "ConnectLink" WHERE "id" IN (
        SELECT "id" FROM "ConnectLink"
        WHERE COALESCE("consumedAt", "revokedAt", "expiresAt") < now() - make_interval(days => ${input.olderThanDays})
          AND ("revokedAt" IS NOT NULL OR "callbackUrl" IS NULL OR "callbackDeliveredAt" IS NOT NULL OR "callbackGaveUpAt" IS NOT NULL)
        LIMIT ${input.limit}
      ) RETURNING "id"
    `)
    return result.rows.length
  },

  /** Revokes every still-claimable link a credential issued (e.g. a deleted account token). */
  async revokeByIssuerCredential(
    input: { issuerCredentialId: string },
    tx: DatabaseClient = db,
  ): Promise<number> {
    return await revokeClaimableWhere(
      eq(connectLinkModel.issuerCredentialId, input.issuerCredentialId),
      tx,
    )
  },

  /** Revokes every still-claimable link a workspace API token issued (the token is being deleted). */
  async revokeByIssuerToken(
    input: { issuerTokenId: string },
    tx: DatabaseClient = db,
  ): Promise<number> {
    return await revokeClaimableWhere(
      eq(connectLinkModel.issuerTokenId, input.issuerTokenId),
      tx,
    )
  },

  /** Revokes every still-claimable link a user issued (the account is being deleted). */
  async revokeByIssuerUser(
    input: { issuerUserId: string },
    tx: DatabaseClient = db,
  ): Promise<number> {
    return await revokeClaimableWhere(
      eq(connectLinkModel.issuerUserId, input.issuerUserId),
      tx,
    )
  },

  /** Revokes every still-claimable link of a workspace that a platform-support session issued. */
  async revokeBySupportIssuers(
    input: { workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<number> {
    return await revokeClaimableWhere(
      and(
        eq(connectLinkModel.workspaceId, input.workspaceId),
        issuedWithoutMembership(connectLinkModel),
      ),
      tx,
    )
  },

  /** Revokes every still-claimable link a user issued in one workspace (the user left it or lost admin access). */
  async revokeByIssuerUserInWorkspace(
    input: { issuerUserId: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<number> {
    return await revokeClaimableWhere(
      and(
        eq(connectLinkModel.issuerUserId, input.issuerUserId),
        eq(connectLinkModel.workspaceId, input.workspaceId),
      ),
      tx,
    )
  },

  /**
   * Re-claims one already-claimed row right before its POST. Succeeds only
   * while the row is still owed and `callbackNextAttemptAt` is still the value
   * this scanner claimed it with, so a slow batch whose lease lapsed (and was
   * claimed again by another scanner) skips the row instead of posting the
   * same event twice. Compared at millisecond precision: JS dates carry no
   * microseconds.
   */
  async reclaimCallback(
    input: { id: string; expectedNextAttemptAt: Date; leaseSeconds: number },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(connectLinkModel)
      .set({
        callbackNextAttemptAt: sql`now() + make_interval(secs => ${input.leaseSeconds})`,
      })
      .where(
        and(
          eq(connectLinkModel.id, input.id),
          isNull(connectLinkModel.callbackDeliveredAt),
          isNull(connectLinkModel.callbackGaveUpAt),
          sql`date_trunc('milliseconds', ${connectLinkModel.callbackNextAttemptAt}) = date_trunc('milliseconds', ${input.expectedNextAttemptAt.toISOString()}::timestamptz)`,
        ),
      )
      .returning({ id: connectLinkModel.id })
    return rows.length > 0
  },
}
