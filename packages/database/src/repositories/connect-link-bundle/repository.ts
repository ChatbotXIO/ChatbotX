import type { EncryptedData } from "@chatbotx.io/encryption"
import {
  and,
  type DatabaseClient,
  db,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  type SQL,
  sql,
} from "../../client"
import {
  CONNECT_LINK_BUNDLE_COOKIE_WINDOW_SECONDS,
  CONNECT_LINK_BUNDLE_MAX_LIVE_ATTEMPTS,
  CONNECT_LINK_BUNDLE_OPENED_THROTTLE_SECONDS,
  type ConnectLinkBundleStatus,
} from "../../partials/connect-link"
import {
  ACTIVE_CONNECT_SESSION_STATUSES,
  ACTIVE_CONNECTION_STATUSES,
} from "../../partials/connection"
import type { IntegrationType } from "../../partials/integration"
import {
  accountApiTokenModel,
  connectionModel,
  connectLinkBundleAccountModel,
  connectLinkBundleModel,
  connectLinkModel,
  connectSessionModel,
  oauthConsentModel,
  userModel,
  workspaceApiTokenModel,
} from "../../schema"
import {
  claimableLink,
  createdWithinStartGrace,
} from "../connect-link/repository"
import {
  issuerRevocationMethods,
  revokeChildrenWhere,
} from "./issuer-revocation"
import { keyRotationMethods } from "./key-rotation"
import { purgeMethods } from "./purge"
import {
  activeBundle,
  bundleColumns,
  type ConnectLinkBundleRow,
  NOW_SQL,
  STATEMENT_NOW_SQL,
  unfinishedChildren,
} from "./shared"

export type { ConnectLinkBundleTokenRow } from "./key-rotation"
export type { ConnectLinkBundleRow } from "./shared"

const expiredBundle = (at: SQL) =>
  sql`${connectLinkBundleModel.revokedAt} IS NULL AND ${connectLinkBundleModel.expiresAt} <= ${at}`

const STATUS_FILTERS: Record<ConnectLinkBundleStatus, (at: SQL) => SQL> = {
  active: (at) => activeBundle(at),
  expired: expiredBundle,
  turned_off: () => sql`${connectLinkBundleModel.revokedAt} IS NOT NULL`,
}

/**
 * Active links sort first (rank 0), then expired and turned-off ones (rank 1),
 * judged as of `at` for the keyset only: a turn-off or expiry after `at` must
 * not move a row under the cursor. The status filter and the returned status
 * use the real now instead.
 */
const rankSql = (at: SQL) =>
  sql<number>`CASE WHEN (${connectLinkBundleModel.revokedAt} IS NULL OR ${connectLinkBundleModel.revokedAt} > ${at}) AND (${connectLinkBundleModel.expiresAt} IS NULL OR ${connectLinkBundleModel.expiresAt} > ${at}) THEN 0 ELSE 1 END`

export type ConnectLinkBundleRank = 0 | 1

export type ConnectLinkBundleCursor = {
  id: string
  rank: ConnectLinkBundleRank
}

type ConnectLinkBundleListRow = ConnectLinkBundleRow & {
  rank: ConnectLinkBundleRank
}

export type ConnectLinkBundleAccountRow = {
  id: string
  provider: IntegrationType
  connectionId: string
  /** The live Connection name, not the name captured at connect time. */
  displayName: string
  connectedAt: Date | null
}

/** The accounts connected now through a link, for one channel. */
export type ConnectLinkBundleProviderAccounts = {
  provider: IntegrationType
  /** Every live account of this channel, not only `newest`. */
  total: number
  /** Newest first. The name is the live `Connection` name. */
  newest: { id: string; displayName: string }[]
}

export const connectLinkBundleRepository = {
  /**
   * The database clock, for a list walk's `asOf`. Taken from the same clock
   * that stamps `revokedAt` (`clock_timestamp()`, never the frozen
   * transaction-start `now()`), so a turn-off after the first page is always
   * later than `asOf`.
   */
  async databaseNow(tx: DatabaseClient = db): Promise<Date> {
    const result = await tx.execute<{ now: string | Date }>(
      sql`SELECT clock_timestamp() AS now`,
    )
    return new Date(result.rows[0].now)
  },

  async insert(
    values: typeof connectLinkBundleModel.$inferInsert,
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkBundleRow> {
    const [row] = await tx
      .insert(connectLinkBundleModel)
      .values(values)
      .returning(bundleColumns())
    return row
  },

  /** Active links of a workspace (the per-workspace cap); reads the `(workspaceId, id)` index range. */
  async countActive(
    input: { workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const [row] = await tx
      .select({ count: sql<number>`count(*)`.mapWith(Number) })
      .from(connectLinkBundleModel)
      .where(
        and(
          eq(connectLinkBundleModel.workspaceId, input.workspaceId),
          activeBundle(),
        ),
      )
    return row?.count ?? 0
  },

  async findById(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkBundleRow | undefined> {
    const [row] = await tx
      .select(bundleColumns())
      .from(connectLinkBundleModel)
      .where(
        and(
          eq(connectLinkBundleModel.id, input.id),
          eq(connectLinkBundleModel.workspaceId, input.workspaceId),
        ),
      )
    return row
  },

  async findByTokenHash(
    input: { tokenHash: string },
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkBundleRow | undefined> {
    const [row] = await tx
      .select(bundleColumns())
      .from(connectLinkBundleModel)
      .where(eq(connectLinkBundleModel.tokenHash, input.tokenHash))
    return row
  },

  /**
   * Locks the bundle row `FOR NO KEY UPDATE`. Not `FOR UPDATE`: a consume
   * transaction holds the child row and then inserts a `ConnectLinkBundleAccount`,
   * whose composite foreign key takes `FOR KEY SHARE` on this row. `FOR UPDATE`
   * conflicts with that, and an untick waiting on the child row would deadlock
   * against it. `FOR NO KEY UPDATE` still serializes every writer of the bundle
   * (create-child, edit, rotate, turn off) and does not conflict with it.
   */
  async lockById(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient,
  ): Promise<ConnectLinkBundleRow | undefined> {
    const [row] = await tx
      .select(bundleColumns())
      .from(connectLinkBundleModel)
      .where(
        and(
          eq(connectLinkBundleModel.id, input.id),
          eq(connectLinkBundleModel.workspaceId, input.workspaceId),
        ),
      )
      .for("no key update")
    return row
  },

  /**
   * Takes `FOR KEY SHARE` on the rows a new attempt's issuer foreign keys point
   * at (the user, the workspace token) and, for a new link, on the account API
   * token its credential id names (that id has no foreign key, so without this
   * lock a delete could commit between the caller's auth and the insert).
   * The attempt insert would take exactly this lock on them anyway, but only
   * AFTER the bundle lock; an account or token deletion locks the issuer first
   * and the bundle second, so taking the issuer first here makes the order the
   * same everywhere. True when every named issuer still exists (a user with a deletion request no longer counts).
   */
  async lockIssuersForKeyShare(
    input: {
      issuerUserId: string | null
      issuerTokenId: string | null
      issuerAccountTokenId?: string | null
      /** The MCP OAuth grant a credential id names; its consent row has no foreign key either. */
      issuerOauthGrant?: { userId: string; clientId: string } | null
    },
    tx: DatabaseClient,
  ): Promise<boolean> {
    if (input.issuerUserId) {
      // An account deletion only marks the row (it is purged later), so the
      // foreign key alone would not stop a link issued during the deletion.
      // The deletion holds this row `FOR UPDATE`, which conflicts with KEY
      // SHARE: a waiter here re-reads the committed row (READ COMMITTED
      // re-evaluates a locked row after the lock is released) and sees the mark.
      const [user] = await tx
        .select({ deletionRequestedAt: userModel.deletionRequestedAt })
        .from(userModel)
        .where(eq(userModel.id, input.issuerUserId))
        .for("key share")
      if (!user || user.deletionRequestedAt) {
        return false
      }
    }
    if (input.issuerTokenId) {
      const tokens = await tx
        .select({ id: workspaceApiTokenModel.id })
        .from(workspaceApiTokenModel)
        .where(eq(workspaceApiTokenModel.id, input.issuerTokenId))
        .for("key share")
      if (tokens.length === 0) {
        return false
      }
    }
    if (input.issuerAccountTokenId) {
      const accountTokens = await tx
        .select({ id: accountApiTokenModel.id })
        .from(accountApiTokenModel)
        .where(eq(accountApiTokenModel.id, input.issuerAccountTokenId))
        .for("key share")
      if (accountTokens.length === 0) {
        return false
      }
    }
    if (input.issuerOauthGrant) {
      // Revoking the grant deletes its consent first and the links second, so
      // a create or attempt that locks the consent here either commits before
      // the revoke reads the links, or finds the consent gone.
      const consents = await tx
        .select({ id: oauthConsentModel.id })
        .from(oauthConsentModel)
        .where(
          and(
            eq(oauthConsentModel.userId, input.issuerOauthGrant.userId),
            eq(oauthConsentModel.clientId, input.issuerOauthGrant.clientId),
          ),
        )
        .for("key share")
      if (consents.length === 0) {
        return false
      }
    }
    return true
  },

  /**
   * Locks the bundle that holds `tokenHash` right now. A waiter behind a
   * "New link" re-evaluates the predicate against the updated row and finds
   * nothing, so the old URL can never start an attempt after the rotate.
   */
  async lockByTokenHash(
    input: { tokenHash: string },
    tx: DatabaseClient,
  ): Promise<ConnectLinkBundleRow | undefined> {
    const [row] = await tx
      .select(bundleColumns())
      .from(connectLinkBundleModel)
      .where(eq(connectLinkBundleModel.tokenHash, input.tokenHash))
      .for("no key update")
    return row
  },

  async findTokenEncrypted(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<EncryptedData | null> {
    const [row] = await tx
      .select({ tokenEncrypted: connectLinkBundleModel.tokenEncrypted })
      .from(connectLinkBundleModel)
      .where(
        and(
          eq(connectLinkBundleModel.id, input.id),
          eq(connectLinkBundleModel.workspaceId, input.workspaceId),
        ),
      )
    return row?.tokenEncrypted ?? null
  },

  /**
   * Keyset page: active links first, then newest first. `allowedProviders`
   * and `status` filter in SQL so a page is never filled and then thinned.
   */
  async list(
    input: {
      workspaceId: string
      /**
       * Ranks the keyset only. Fixed for a whole walk (the first page sets it, the cursor carries it):
       * a link that expires between two pages must not change rank under the
       * cursor, or it would be skipped or listed twice.
       */
      asOf: Date
      after?: ConnectLinkBundleCursor
      limit: number
      allowedProviders?: IntegrationType[]
      status?: ConnectLinkBundleStatus
    },
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkBundleListRow[]> {
    const { after } = input
    const asOf = sql`${input.asOf.toISOString()}::timestamptz`
    const rank = rankSql(asOf)
    const rows = await tx
      .select({ ...bundleColumns(), rank: rank.mapWith(Number) })
      .from(connectLinkBundleModel)
      .where(
        and(
          eq(connectLinkBundleModel.workspaceId, input.workspaceId),
          input.allowedProviders
            ? sql`${connectLinkBundleModel.providers} <@ ARRAY[${sql.join(
                input.allowedProviders.map((provider) => sql`${provider}`),
                sql`, `,
              )}]::text[]`
            : undefined,
          input.status ? STATUS_FILTERS[input.status](NOW_SQL()) : undefined,
          after
            ? or(
                sql`${rank} > ${after.rank}`,
                and(
                  sql`${rank} = ${after.rank}`,
                  lt(connectLinkBundleModel.id, after.id),
                ),
              )
            : undefined,
        ),
      )
      .orderBy(rank, desc(connectLinkBundleModel.id))
      .limit(input.limit)
    return rows.map((row) => ({ ...row, rank: row.rank === 0 ? 0 : 1 }))
  },

  /** Currently connected accounts per bundle: joins the live Connection status. */
  async countConnectedAccounts(
    input: { workspaceId: string; bundleIds: string[] },
    tx: DatabaseClient = db,
  ): Promise<Map<string, number>> {
    if (input.bundleIds.length === 0) {
      return new Map()
    }
    const rows = await tx
      .select({
        bundleId: connectLinkBundleAccountModel.bundleId,
        count: sql<number>`count(*)`.mapWith(Number),
      })
      .from(connectLinkBundleAccountModel)
      .innerJoin(
        connectionModel,
        eq(connectionModel.id, connectLinkBundleAccountModel.connectionId),
      )
      .where(
        and(
          eq(connectLinkBundleAccountModel.workspaceId, input.workspaceId),
          inArray(connectLinkBundleAccountModel.bundleId, input.bundleIds),
          inArray(connectionModel.status, ACTIVE_CONNECTION_STATUSES),
        ),
      )
      .groupBy(connectLinkBundleAccountModel.bundleId)
    return new Map(rows.map((row) => [row.bundleId, row.count]))
  },

  /** Keyset page of the bundle's currently connected accounts, newest first. */
  async listAccounts(
    input: {
      workspaceId: string
      bundleId: string
      before?: string
      limit: number
    },
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkBundleAccountRow[]> {
    return await tx
      .select({
        id: connectLinkBundleAccountModel.id,
        provider: connectLinkBundleAccountModel.provider,
        connectionId: connectLinkBundleAccountModel.connectionId,
        displayName: connectionModel.displayName,
        connectedAt: connectionModel.connectedAt,
      })
      .from(connectLinkBundleAccountModel)
      .innerJoin(
        connectionModel,
        eq(connectionModel.id, connectLinkBundleAccountModel.connectionId),
      )
      .where(
        and(
          eq(connectLinkBundleAccountModel.workspaceId, input.workspaceId),
          eq(connectLinkBundleAccountModel.bundleId, input.bundleId),
          inArray(connectionModel.status, ACTIVE_CONNECTION_STATUSES),
          input.before
            ? lt(connectLinkBundleAccountModel.id, input.before)
            : undefined,
        ),
      )
      .orderBy(desc(connectLinkBundleAccountModel.id))
      .limit(input.limit)
  },

  /** Written in the connect transaction. A reconnect of the same account is a no-op. */
  async upsertAccount(
    values: typeof connectLinkBundleAccountModel.$inferInsert,
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .insert(connectLinkBundleAccountModel)
      .values(values)
      .onConflictDoNothing({
        target: [
          connectLinkBundleAccountModel.workspaceId,
          connectLinkBundleAccountModel.bundleId,
          connectLinkBundleAccountModel.connectionId,
        ],
      })
  },

  /**
   * Edit / rotate under the caller's lock. Bumps `revision`; the caller has
   * already checked `expectedRevision`, which stays in the predicate as the
   * last line of defence.
   */
  async update(
    input: {
      id: string
      workspaceId: string
      expectedRevision: number
      values: Partial<
        Pick<
          typeof connectLinkBundleModel.$inferInsert,
          "name" | "providers" | "tokenHash" | "tokenEncrypted"
        >
      >
    },
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkBundleRow | undefined> {
    const [row] = await tx
      .update(connectLinkBundleModel)
      .set({
        ...input.values,
        revision: sql`${connectLinkBundleModel.revision} + 1`,
      })
      .where(
        and(
          eq(connectLinkBundleModel.id, input.id),
          eq(connectLinkBundleModel.workspaceId, input.workspaceId),
          eq(connectLinkBundleModel.revision, input.expectedRevision),
          activeBundle(),
        ),
      )
      .returning(bundleColumns())
    return row
  },

  /** Irreversible. Returns the row only when this call turned it off. */
  async revoke(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkBundleRow | undefined> {
    const [row] = await tx
      .update(connectLinkBundleModel)
      .set({
        revokedAt: NOW_SQL(),
        tokenEncrypted: null,
        revision: sql`${connectLinkBundleModel.revision} + 1`,
      })
      .where(
        and(
          eq(connectLinkBundleModel.id, input.id),
          eq(connectLinkBundleModel.workspaceId, input.workspaceId),
          isNull(connectLinkBundleModel.revokedAt),
        ),
      )
      .returning(bundleColumns())
    return row
  },

  /**
   * The "Last opened" beacon: one conditional update per bundle per throttle
   * window, only while the link is active. It deliberately leaves `revision`
   * alone and re-assigns `updatedAt` to itself (the shared `$onUpdate` would
   * otherwise bump it on every beacon). True when this call recorded it.
   */
  async touchOpened(
    input: { tokenHash: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(connectLinkBundleModel)
      .set({
        lastOpenedAt: sql`now()`,
        updatedAt: sql`${connectLinkBundleModel.updatedAt}`,
      })
      .where(
        and(
          eq(connectLinkBundleModel.tokenHash, input.tokenHash),
          activeBundle(),
          or(
            isNull(connectLinkBundleModel.lastOpenedAt),
            sql`${connectLinkBundleModel.lastOpenedAt} <= now() - make_interval(secs => ${CONNECT_LINK_BUNDLE_OPENED_THROTTLE_SECONDS})`,
          ),
        ),
      )
      .returning({ id: connectLinkBundleModel.id })
    return rows.length > 0
  },

  /**
   * The slots a bundle's visitors occupy, counted up to the cap: unfinished
   * children that either have no session yet and are inside the start-up grace,
   * or whose bound session is still in flight and unexpired. A child that
   * outlives its abandoned session holds nothing. Call under `lockById`.
   *
   * The session check is a lateral join, so it is looked up per child through
   * `ConnectSession_connectLinkId_idx`. As a plain `EXISTS` the planner hashes
   * every unexpired session of every workspace instead.
   */
  async countOccupiedChildren(
    input: { workspaceId: string; bundleId: string },
    tx: DatabaseClient,
  ): Promise<number> {
    const asOf = STATEMENT_NOW_SQL()
    const liveSession = tx
      .select({ live: sql<number>`1`.as("live") })
      .from(connectSessionModel)
      .where(
        and(
          eq(connectSessionModel.connectLinkId, connectLinkModel.id),
          eq(connectSessionModel.workspaceId, connectLinkModel.workspaceId),
          sql`${connectSessionModel.id}::text = ${connectLinkModel.activeSessionId}`,
          inArray(connectSessionModel.status, ACTIVE_CONNECT_SESSION_STATUSES),
          sql`${connectSessionModel.expiresAt} > ${asOf}`,
        ),
      )
      .limit(1)
      .as("occupied")
    const rows = await tx
      .select({ id: connectLinkModel.id })
      .from(connectLinkModel)
      .leftJoinLateral(liveSession, sql`true`)
      .where(
        and(
          unfinishedChildren(input),
          or(
            and(
              isNull(connectLinkModel.activeSessionId),
              createdWithinStartGrace(asOf),
            ),
            isNotNull(liveSession.live),
          ),
        ),
      )
      .limit(CONNECT_LINK_BUNDLE_MAX_LIVE_ATTEMPTS)
    return rows.length
  },

  async findChildByAttemptHash(
    input: { bundleId: string; attemptTokenHash: string },
    tx: DatabaseClient,
  ) {
    return await tx.query.connectLinkModel.findFirst({
      where: {
        bundleId: input.bundleId,
        bundleAttemptTokenHash: input.attemptTokenHash,
      },
    })
  },

  /**
   * Revokes the bundle's unfinished children (only `providers` when given),
   * including ones mid-OAuth, and cancels their bound sessions. Call under
   * `lockById`. The set is every unfinished child of the bundle: bounded by
   * the child lifetime and the start rate limits, not by the slot cap.
   */
  async revokeUnfinishedChildren(
    input: {
      workspaceId: string
      bundleId: string
      providers?: IntegrationType[]
      /** Set when the link's address stays the same (an untick). */
      keepBrowserNonce?: boolean
    },
    tx: DatabaseClient,
  ): Promise<void> {
    await revokeChildrenWhere(unfinishedChildren(input), tx, {
      keepBrowserNonce: input.keepBrowserNonce,
    })
  },

  /**
   * Cuts every browser cookie of the bundle's recent attempts, finished ones
   * included, so a browser that connected just before a "New link" or a
   * turn-off can no longer be sent to (or shown) the link's address. Bounded to
   * the cookie's lifetime; call under `lockById`.
   */
  async clearBrowserNonces(
    input: { workspaceId: string; bundleId: string },
    tx: DatabaseClient,
  ): Promise<void> {
    await tx
      .update(connectLinkModel)
      .set({ activeBrowserNonceHash: null })
      .where(
        and(
          eq(connectLinkModel.workspaceId, input.workspaceId),
          eq(connectLinkModel.bundleId, input.bundleId),
          isNotNull(connectLinkModel.activeBrowserNonceHash),
          sql`${connectLinkModel.createdAt} > now() - make_interval(secs => ${CONNECT_LINK_BUNDLE_COOKIE_WINDOW_SECONDS})`,
        ),
      )
  },

  /**
   * The attempt a browser cookie proves, together with its bundle and the
   * bundle's token ciphertext, read in ONE statement (one snapshot). A "New
   * link" commits the new ciphertext and clears the nonces in one transaction,
   * so this returns either the old pair or nothing, never the new address for
   * an old cookie. Bounded to the cookie's lifetime, so a nonce saved on an
   * older attempt (past the window of the clear in `clearBrowserNonces`) never
   * matches. The ciphertext is for the caller's decryption only.
   */
  async findAttemptByBrowserCookie(
    input: { linkId: string; nonceHash: string },
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .select({
        child: getTableColumns(connectLinkModel),
        bundle: bundleColumns(),
        tokenEncrypted: connectLinkBundleModel.tokenEncrypted,
      })
      .from(connectLinkModel)
      .innerJoin(
        connectLinkBundleModel,
        and(
          eq(connectLinkBundleModel.workspaceId, connectLinkModel.workspaceId),
          eq(connectLinkBundleModel.id, connectLinkModel.bundleId),
        ),
      )
      .where(
        and(
          eq(connectLinkModel.id, input.linkId),
          eq(connectLinkModel.activeBrowserNonceHash, input.nonceHash),
          sql`${connectLinkModel.createdAt} > now() - make_interval(secs => ${CONNECT_LINK_BUNDLE_COOKIE_WINDOW_SECONDS})`,
        ),
      )
    return row
  },

  /** The bundle an attempt belongs to, for a comparison only: nothing else about it is read. */
  async findChildBundleId(
    input: { id: string },
    tx: DatabaseClient = db,
  ): Promise<string | undefined> {
    const [row] = await tx
      .select({ bundleId: connectLinkModel.bundleId })
      .from(connectLinkModel)
      .where(eq(connectLinkModel.id, input.id))
    return row?.bundleId ?? undefined
  },

  /**
   * Per provider: how many accounts are connected now, and the newest few.
   * One bounded read (window functions over the bundle's account rows joined
   * to their live `Connection`), so the page never depends on a page size.
   */
  async summarizeAccounts(
    input: { workspaceId: string; bundleId: string; perProvider: number },
    tx: DatabaseClient = db,
  ): Promise<ConnectLinkBundleProviderAccounts[]> {
    const ranked = tx
      .select({
        id: connectLinkBundleAccountModel.id,
        provider: connectLinkBundleAccountModel.provider,
        displayName: connectionModel.displayName,
        total:
          sql<number>`(count(*) over (partition by ${connectLinkBundleAccountModel.provider}))`
            .mapWith(Number)
            .as("total"),
        position:
          sql<number>`(row_number() over (partition by ${connectLinkBundleAccountModel.provider} order by ${connectLinkBundleAccountModel.id} desc))`
            .mapWith(Number)
            .as("position"),
      })
      .from(connectLinkBundleAccountModel)
      .innerJoin(
        connectionModel,
        eq(connectionModel.id, connectLinkBundleAccountModel.connectionId),
      )
      .where(
        and(
          eq(connectLinkBundleAccountModel.workspaceId, input.workspaceId),
          eq(connectLinkBundleAccountModel.bundleId, input.bundleId),
          inArray(connectionModel.status, ACTIVE_CONNECTION_STATUSES),
        ),
      )
      .as("ranked")
    const rows = await tx
      .select()
      .from(ranked)
      .where(lte(ranked.position, input.perProvider))
      .orderBy(ranked.provider, ranked.position)
    const byProvider = new Map<
      IntegrationType,
      ConnectLinkBundleProviderAccounts
    >()
    for (const row of rows) {
      const entry = byProvider.get(row.provider) ?? {
        provider: row.provider,
        total: row.total,
        newest: [],
      }
      entry.newest.push({ id: row.id, displayName: row.displayName })
      byProvider.set(row.provider, entry)
    }
    return [...byProvider.values()]
  },

  /**
   * Locks one attempt for its own release. `bundleId IS NOT NULL` keeps this
   * the only way to reach a child by id: the legacy by-id paths exclude them.
   */
  async lockChild(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient,
  ) {
    const [row] = await tx
      .select({
        id: connectLinkModel.id,
        tokenHash: connectLinkModel.tokenHash,
        activeSessionId: connectLinkModel.activeSessionId,
      })
      .from(connectLinkModel)
      .where(
        and(
          eq(connectLinkModel.id, input.id),
          eq(connectLinkModel.workspaceId, input.workspaceId),
          isNotNull(connectLinkModel.bundleId),
          claimableLink(),
        ),
      )
      .for("no key update")
    return row
  },

  /**
   * Ends an attempt of a standing link whose session just failed or was
   * denied: revoked, so it stops occupying a slot (a
   * visitor who keeps being refused must not lock everyone else out for the
   * attempt's lifetime). Only while that session is still the bound one, as
   * `releaseSession` does, so a session that lost a race to a newer start
   * never ends the newer one. The browser's nonce stays so it can still be
   * told why. True when this call ended it.
   */
  async finishFailedChild(
    input: { id: string; sessionId: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .update(connectLinkModel)
      .set({ revokedAt: sql`now()`, activeSessionId: null })
      .where(
        and(
          eq(connectLinkModel.id, input.id),
          isNotNull(connectLinkModel.bundleId),
          eq(connectLinkModel.activeSessionId, input.sessionId),
          claimableLink(),
        ),
      )
      .returning({ id: connectLinkModel.id })
    return rows.length > 0
  },

  /** Revokes an attempt locked by `lockChild`. */
  async revokeLockedChild(
    input: { id: string },
    tx: DatabaseClient,
  ): Promise<void> {
    await tx
      .update(connectLinkModel)
      .set({
        revokedAt: sql`now()`,
        activeSessionId: null,
        activeBrowserNonceHash: null,
      })
      .where(eq(connectLinkModel.id, input.id))
  },

  ...purgeMethods,
  ...issuerRevocationMethods,
  ...keyRotationMethods,
}
