import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  and,
  db,
  eq,
  exists,
  findOrFail,
  inArray,
  isNotNull,
  isUniqueViolationError,
  type SQL,
  sql,
} from "@chatbotx.io/database/client"
import {
  ACTIVE_CONNECTION_STATUSES,
  type ConnectionStatus,
  channelTypes,
  contactSources,
  integrationTypes,
} from "@chatbotx.io/database/partials"
import { connectionRepository } from "@chatbotx.io/database/repositories"
import {
  CONTACT_INBOX_SOURCE_ID_KEY,
  connectionModel,
  integrationZaloPersonalModel,
} from "@chatbotx.io/database/schema"
import type { IntegrationZaloPersonalModel } from "@chatbotx.io/database/types"
import type { AuthValue } from "@chatbotx.io/sdk"
import { BaseService } from "../base.service"
import { coexistService } from "../coexist/service"
import {
  CONNECTION_STORE_BINDINGS,
  type ConnectionQuotaConsumption,
  upsertConnectionRow,
  withQuotaCompensation,
} from "../connection"
import { connectionStateService } from "../connection/state-service"
import {
  CONTACT_ALREADY_ON_INBOX_MESSAGE,
  createContactWithInbox,
} from "../contact/create-with-inbox"
import { contactInboxService } from "../contact-inbox/service"
import {
  ChatbotXException,
  channelDuplicatedException,
  notFoundException,
} from "../errors"
import { inboxService } from "../inbox/service"
import { logger } from "../logger"

/**
 * Structural copy of `@chatbotx.io/integration-zalo-personal`'s auth (business
 * does not depend on integration packages): the Zalo Web session and, when
 * the channel has one, its own proxy URL, both encrypted.
 */
export type ZaloPersonalIntegrationAuth = {
  authType: "custom"
  zaloUserId: string
  session: Record<string, unknown>
  proxy?: ZaloPersonalEncryptedProxy
  /** Index of the proxy in use in the list `proxy` holds. */
  proxyActive?: number
}

/** The channel's proxy list as stored in `auth.proxy`: an encrypted blob. */
export type ZaloPersonalEncryptedProxy = Record<string, unknown>

/** The intervals a channel can retry its dead proxies at, in minutes. */
export const ZALO_PERSONAL_PROXY_RETRY_MINUTES = [5, 15, 30, 60] as const
export type ZaloPersonalProxyRetryMinutes =
  (typeof ZALO_PERSONAL_PROXY_RETRY_MINUTES)[number]

/** A channel stopped for its proxies whose dead proxies are retried. */
export type ZaloPersonalProxyRetryTarget = Pick<
  IntegrationZaloPersonalModel,
  "id" | "workspaceId" | "zaloUserId" | "auth"
> & { proxyRetryMinutes: number }

export type ZaloPersonalProfile = {
  displayName: string
  avatar: string | null
  phoneNumber: string | null
}

/**
 * Why a listener stopped, stored on `IntegrationZaloPersonal.lastError`:
 * - `session_expired`: Zalo no longer accepts the session (logged out on the
 *   phone, expired). A new QR scan is the only fix.
 * - `session_replaced`: another Zalo Web session (chat.zalo.me, another
 *   server) took over. "Reconnect" can reuse the session.
 * - `proxy_unreachable`: the channel's own proxy stopped working (down,
 *   password changed, no longer tunnels to Zalo). Fixed by editing the proxy.
 */
export const zaloPersonalListenerErrors = {
  sessionExpired: "session_expired",
  sessionReplaced: "session_replaced",
  proxyUnreachable: "proxy_unreachable",
} as const
export type ZaloPersonalListenerError =
  (typeof zaloPersonalListenerErrors)[keyof typeof zaloPersonalListenerErrors]

const ZALO_USER_ID_UNIQUE_CONSTRAINT = "IntegrationZaloPersonal_zaloUserId_key"

export type ZaloPersonalAccountWithStatus = Pick<
  IntegrationZaloPersonalModel,
  | "id"
  | "inboxId"
  | "zaloUserId"
  | "name"
  | "avatar"
  | "phoneNumber"
  | "lastConnectedAt"
  | "createdAt"
> & {
  lastError: ZaloPersonalListenerError | null
  status: ConnectionStatus
  /**
   * The encrypted proxy blob, for the caller to describe (host and port)
   * server-side. Never send it to a client as is.
   */
  proxy: ZaloPersonalEncryptedProxy | null
  /** Index of the proxy in use in that list; null without one. */
  proxyActive: number | null
  /** Minutes between retries of dead proxies; null: off. */
  proxyRetryMinutes: number | null
}

/** What the worker's listener supervisor needs per connected account. */
export type ZaloPersonalListenTarget = Pick<
  IntegrationZaloPersonalModel,
  "id" | "workspaceId" | "inboxId" | "zaloUserId" | "auth" | "proxyRetryMinutes"
>

/**
 * A new session from a QR scan keeps the channel's proxy list and the one in
 * use: the scan replaces the login, not the address the channel goes out
 * from. A proxy in the new auth (a re-scan made through it) wins over the
 * stored one. `jsonb_strip_nulls` drops `proxyActive` when there is none.
 */
const keepStoredProxy = (auth: ZaloPersonalIntegrationAuth): SQL =>
  sql`(CASE WHEN ${integrationZaloPersonalModel.auth} ? 'proxy'
    THEN jsonb_strip_nulls(jsonb_build_object(
      'proxy', ${integrationZaloPersonalModel.auth} -> 'proxy',
      'proxyActive', ${integrationZaloPersonalModel.auth} -> 'proxyActive'))
    ELSE '{}'::jsonb END) || ${JSON.stringify(auth)}::jsonb`

/** Rolls back a proxy retry resume whose account no longer waits for it. */
class ProxyRetryNoLongerDue extends Error {}

const byIdInWorkspace = (props: { id: string; workspaceId: string }) =>
  and(
    eq(integrationZaloPersonalModel.id, props.id),
    eq(integrationZaloPersonalModel.workspaceId, props.workspaceId),
  )

const activeConnectionExists = () =>
  exists(
    db
      .select({ id: connectionModel.id })
      .from(connectionModel)
      .where(
        and(
          eq(
            connectionModel.workspaceId,
            integrationZaloPersonalModel.workspaceId,
          ),
          eq(connectionModel.provider, integrationTypes.enum.zaloPersonal),
          eq(connectionModel.sourceId, integrationZaloPersonalModel.zaloUserId),
          inArray(connectionModel.status, [...ACTIVE_CONNECTION_STATUSES]),
        ),
      ),
  )

class IntegrationZaloPersonalService extends BaseService {
  /**
   * Accounts whose connection is active, for the listener supervisor. A
   * paused, disconnected or `needs_reauth` account is never listened to: a
   * listener there would either fail to log in or kick the user's own Zalo
   * Web session out. Ordered by id so supervisors scan in a stable order.
   */
  async listListenTargets(props: {
    limit: number
  }): Promise<ZaloPersonalListenTarget[]> {
    return await db
      .select({
        id: integrationZaloPersonalModel.id,
        workspaceId: integrationZaloPersonalModel.workspaceId,
        inboxId: integrationZaloPersonalModel.inboxId,
        zaloUserId: integrationZaloPersonalModel.zaloUserId,
        auth: integrationZaloPersonalModel.auth,
        proxyRetryMinutes: integrationZaloPersonalModel.proxyRetryMinutes,
      })
      .from(integrationZaloPersonalModel)
      .where(activeConnectionExists())
      .orderBy(integrationZaloPersonalModel.id)
      .limit(props.limit)
  }

  /**
   * Accounts stopped because every proxy of theirs is dead, whose retry is
   * on: the listener supervisor tests their proxies again on schedule. Only
   * while the connection still waits for a fix (`needs_reauth`): a paused or
   * disconnected account is left alone.
   */
  async listProxyRetryTargets(props: {
    limit: number
  }): Promise<ZaloPersonalProxyRetryTarget[]> {
    const rows = await db
      .select({
        id: integrationZaloPersonalModel.id,
        workspaceId: integrationZaloPersonalModel.workspaceId,
        zaloUserId: integrationZaloPersonalModel.zaloUserId,
        auth: integrationZaloPersonalModel.auth,
        proxyRetryMinutes: integrationZaloPersonalModel.proxyRetryMinutes,
      })
      .from(integrationZaloPersonalModel)
      .innerJoin(
        connectionModel,
        and(
          eq(
            connectionModel.workspaceId,
            integrationZaloPersonalModel.workspaceId,
          ),
          eq(connectionModel.provider, integrationTypes.enum.zaloPersonal),
          eq(connectionModel.sourceId, integrationZaloPersonalModel.zaloUserId),
        ),
      )
      .where(
        and(
          eq(
            integrationZaloPersonalModel.lastError,
            zaloPersonalListenerErrors.proxyUnreachable,
          ),
          isNotNull(integrationZaloPersonalModel.proxyRetryMinutes),
          eq(connectionModel.status, "needs_reauth"),
        ),
      )
      .orderBy(integrationZaloPersonalModel.id)
      .limit(props.limit)
    return rows.flatMap((row) =>
      row.proxyRetryMinutes === null
        ? []
        : [{ ...row, proxyRetryMinutes: row.proxyRetryMinutes }],
    )
  }

  async listByWorkspace(props: {
    workspaceId: string
  }): Promise<IntegrationZaloPersonalModel[]> {
    return await db.query.integrationZaloPersonalModel.findMany({
      where: { workspaceId: props.workspaceId },
      orderBy: { createdAt: "asc" },
    })
  }

  /**
   * The workspace's accounts with their connection state, for the settings
   * list and the public API. `auth` is never selected.
   */
  async listWithStatus(props: {
    workspaceId: string
    id?: string
  }): Promise<ZaloPersonalAccountWithStatus[]> {
    const rows = await db
      .select({
        id: integrationZaloPersonalModel.id,
        inboxId: integrationZaloPersonalModel.inboxId,
        zaloUserId: integrationZaloPersonalModel.zaloUserId,
        name: integrationZaloPersonalModel.name,
        avatar: integrationZaloPersonalModel.avatar,
        phoneNumber: integrationZaloPersonalModel.phoneNumber,
        lastError: integrationZaloPersonalModel.lastError,
        lastConnectedAt: integrationZaloPersonalModel.lastConnectedAt,
        createdAt: integrationZaloPersonalModel.createdAt,
        status: connectionModel.status,
        proxy: sql<ZaloPersonalEncryptedProxy | null>`${integrationZaloPersonalModel.auth} -> 'proxy'`,
        proxyActive: sql<
          number | null
        >`(${integrationZaloPersonalModel.auth} ->> 'proxyActive')::int`,
        proxyRetryMinutes: integrationZaloPersonalModel.proxyRetryMinutes,
      })
      .from(integrationZaloPersonalModel)
      .leftJoin(
        connectionModel,
        and(
          eq(
            connectionModel.workspaceId,
            integrationZaloPersonalModel.workspaceId,
          ),
          eq(connectionModel.provider, integrationTypes.enum.zaloPersonal),
          eq(connectionModel.sourceId, integrationZaloPersonalModel.zaloUserId),
        ),
      )
      .where(
        and(
          eq(integrationZaloPersonalModel.workspaceId, props.workspaceId),
          ...(props.id ? [eq(integrationZaloPersonalModel.id, props.id)] : []),
        ),
      )
      .orderBy(integrationZaloPersonalModel.createdAt)
    return rows.map((row) => ({
      ...row,
      lastError: row.lastError as ZaloPersonalListenerError | null,
      status: row.status ?? "disconnected",
    }))
  }

  async getWithStatus(props: {
    workspaceId: string
    id: string
  }): Promise<ZaloPersonalAccountWithStatus> {
    const [row] = await this.listWithStatus(props)
    if (!row) {
      throw notFoundException("Zalo personal account not found")
    }
    return row
  }

  findById(props: { id: string; workspaceId: string }) {
    return findOrFail({
      table: integrationZaloPersonalModel,
      where: { id: props.id, workspaceId: props.workspaceId },
      message: "Zalo personal account not found",
    })
  }

  /**
   * An account whose Connection is active. A disconnected, paused or expired
   * account keeps its row (and session), which must not be used to act for
   * it: flow steps, lookups and friend requests go through this.
   */
  private async findActive(
    where: SQL | undefined,
  ): Promise<IntegrationZaloPersonalModel> {
    const [row] = await db
      .select()
      .from(integrationZaloPersonalModel)
      .where(and(where, activeConnectionExists()))
      .limit(1)
    if (!row) {
      throw notFoundException(
        "Zalo personal account not found or not connected",
      )
    }
    return row
  }

  findActiveById(props: { id: string; workspaceId: string }) {
    return this.findActive(
      and(
        eq(integrationZaloPersonalModel.id, props.id),
        eq(integrationZaloPersonalModel.workspaceId, props.workspaceId),
      ),
    )
  }

  findByInboxIdForWorkspace(props: { inboxId: string; workspaceId: string }) {
    return this.findActive(
      and(
        eq(integrationZaloPersonalModel.inboxId, props.inboxId),
        eq(integrationZaloPersonalModel.workspaceId, props.workspaceId),
      ),
    )
  }

  async findByZaloUserId(
    zaloUserId: string,
  ): Promise<IntegrationZaloPersonalModel | null> {
    const row = await db.query.integrationZaloPersonalModel.findFirst({
      where: { zaloUserId },
    })
    return row ?? null
  }

  /**
   * Stores a session from a QR scan. A new account opens a new inbox; the
   * account this workspace already has (expired, replaced, disconnected or
   * even still connected) gets the new session and is connected again, so a
   * re-scan never makes a second inbox. An account held by another
   * workspace is refused: two listeners on one account would kick each
   * other out.
   */
  async connectFromQr(input: {
    workspaceId: string
    ownerId: string
    actorUserId: string
    zaloUserId: string
    auth: ZaloPersonalIntegrationAuth
    profile: ZaloPersonalProfile
  }): Promise<{
    integrationId: string
    inboxId: string
    reconnected: boolean
  }> {
    const existing = await this.findByZaloUserId(input.zaloUserId)
    if (existing && existing.workspaceId !== input.workspaceId) {
      throw channelDuplicatedException()
    }
    if (existing) {
      await this.replaceSession({ row: existing, ...input })
      return {
        integrationId: existing.id,
        inboxId: existing.inboxId,
        reconnected: true,
      }
    }
    try {
      return { ...(await this.connectNew(input)), reconnected: false }
    } catch (error) {
      if (isUniqueViolationError(error, ZALO_USER_ID_UNIQUE_CONSTRAINT)) {
        throw channelDuplicatedException()
      }
      throw error
    }
  }

  private async replaceSession(input: {
    row: IntegrationZaloPersonalModel
    auth: ZaloPersonalIntegrationAuth
    profile: ZaloPersonalProfile
  }): Promise<void> {
    const { row, auth, profile } = input
    await connectionStateService.commitReconnect({
      inboxId: row.inboxId,
      workspaceId: row.workspaceId,
      auth: auth as AuthValue,
      writeAuth: async (tx) => {
        await tx
          .update(integrationZaloPersonalModel)
          .set({
            auth: keepStoredProxy(auth),
            name: profile.displayName,
            avatar: profile.avatar,
            phoneNumber: profile.phoneNumber,
            lastError: null,
          })
          .where(
            and(
              eq(integrationZaloPersonalModel.id, row.id),
              eq(integrationZaloPersonalModel.workspaceId, row.workspaceId),
            ),
          )
      },
    })
  }

  private async connectNew(input: {
    workspaceId: string
    ownerId: string
    actorUserId: string
    zaloUserId: string
    auth: ZaloPersonalIntegrationAuth
    profile: ZaloPersonalProfile
  }): Promise<{ integrationId: string; inboxId: string }> {
    const { workspaceId, ownerId, zaloUserId, auth, profile } = input
    const quotaConsumption: ConnectionQuotaConsumption = {
      consumed: false,
      workspaceUsageIncremented: false,
    }
    return await withQuotaCompensation(
      { ownerId, quotaConsumption, context: { provider: "zaloPersonal" } },
      () =>
        db.transaction(async (tx) => {
          if (
            await inboxService.isConnected({
              tx,
              channel: integrationTypes.enum.zaloPersonal,
              sourceId: zaloUserId,
              workspaceId,
            })
          ) {
            throw channelDuplicatedException()
          }
          // Present when this account was connected here before and its row
          // removed on disconnect: the Connection row is revived.
          const existingConnection =
            await connectionRepository.findByProviderSourceId(
              { workspaceId, provider: "zaloPersonal", sourceId: zaloUserId },
              tx,
            )
          const { inbox } = await inboxService.create({
            tx,
            ownerId,
            data: {
              workspaceId,
              name: profile.displayName,
              channel: integrationTypes.enum.zaloPersonal,
              sourceId: zaloUserId,
            },
            skipQuota: true,
          })
          await upsertConnectionRow({
            tx,
            workspaceId,
            provider: "zaloPersonal",
            kind: "channel",
            descriptor: {
              sourceId: zaloUserId,
              displayName: profile.displayName,
            },
            auth: auth as AuthValue,
            extraConfig: {},
            existing: existingConnection,
            store: CONNECTION_STORE_BINDINGS.zaloPersonal as NonNullable<
              (typeof CONNECTION_STORE_BINDINGS)["zaloPersonal"]
            >,
            ownerId,
            quotaConsumption,
            actorUserId: input.actorUserId,
            inboxId: inbox.id,
          })
          // Profile fields the generic binding does not own.
          const [integration] = await tx
            .update(integrationZaloPersonalModel)
            .set({
              name: profile.displayName,
              avatar: profile.avatar,
              phoneNumber: profile.phoneNumber,
              lastError: null,
            })
            .where(
              and(
                eq(integrationZaloPersonalModel.inboxId, inbox.id),
                eq(integrationZaloPersonalModel.workspaceId, workspaceId),
              ),
            )
            .returning({ id: integrationZaloPersonalModel.id })
          if (!integration) {
            throw new Error(
              `integrationZaloPersonalService.connect: row missing for inbox ${inbox.id}`,
            )
          }
          return { integrationId: integration.id, inboxId: inbox.id }
        }),
    )
  }

  /**
   * "Reconnect" without a QR scan: makes the account active again with the
   * session it already has (after `session_replaced`). The caller verifies
   * the session with Zalo first; a dead one needs a QR scan instead.
   */
  async reactivate(props: { id: string; workspaceId: string }): Promise<void> {
    const row = await this.findById(props)
    await connectionStateService.commitReconnect({
      inboxId: row.inboxId,
      workspaceId: row.workspaceId,
      auth: row.auth as AuthValue,
      writeAuth: async (tx) => {
        await tx
          .update(integrationZaloPersonalModel)
          .set({ lastError: null })
          .where(
            and(
              eq(integrationZaloPersonalModel.id, row.id),
              eq(integrationZaloPersonalModel.workspaceId, row.workspaceId),
            ),
          )
      },
    })
  }

  /** The listener is up: clears the last error, records when. */
  async markListening(props: { id: string; workspaceId: string }) {
    await db
      .update(integrationZaloPersonalModel)
      .set({ lastError: null, lastConnectedAt: new Date() })
      .where(
        and(
          eq(integrationZaloPersonalModel.id, props.id),
          eq(integrationZaloPersonalModel.workspaceId, props.workspaceId),
        ),
      )
  }

  /**
   * The listener stopped for a reason only the user can fix: the account
   * leaves the active set (so no supervisor keeps retrying and fighting the
   * user's own Zalo Web) and the inbox shows as needing a reconnect.
   */
  async markListenerStopped(props: {
    id: string
    workspaceId: string
    error: ZaloPersonalListenerError
  }): Promise<void> {
    const [row] = await db
      .update(integrationZaloPersonalModel)
      .set({ lastError: props.error })
      .where(
        and(
          eq(integrationZaloPersonalModel.id, props.id),
          eq(integrationZaloPersonalModel.workspaceId, props.workspaceId),
        ),
      )
      .returning({ zaloUserId: integrationZaloPersonalModel.zaloUserId })
    if (!row) {
      logger.warn(
        { integrationId: props.id, workspaceId: props.workspaceId },
        "Zalo personal listener stopped for an account that no longer exists",
      )
      return
    }
    await connectionStateService.markUnhealthyByIdentifier({
      provider: "zaloPersonal",
      identifier: row.zaloUserId,
      workspaceId: props.workspaceId,
      // The session is fine; the channel could not reach Zalo through the
      // proxy it must use. `lastError` keeps the exact reason.
      reason:
        props.error === zaloPersonalListenerErrors.proxyUnreachable
          ? "verify_failed"
          : "token_revoked",
    })
  }

  /**
   * Sets (or, with `null`, removes) the channel's own proxy list: `proxy` is
   * the list already encrypted for this account, `proxyActive` the index of
   * the one to use. Changes only `auth.proxy` and `auth.proxyActive`, in one
   * statement, so a QR scan landing at the same time keeps its session. The
   * caller has checked the session works through the chosen proxy; a channel
   * stopped for its old proxies is connected again.
   */
  async setProxy(props: {
    workspaceId: string
    id: string
    proxy: ZaloPersonalEncryptedProxy | null
    proxyActive?: number
  }): Promise<void> {
    const [row] = await db
      .update(integrationZaloPersonalModel)
      .set({
        auth: props.proxy
          ? sql`${integrationZaloPersonalModel.auth} || jsonb_build_object('proxy', ${JSON.stringify(props.proxy)}::jsonb, 'proxyActive', ${props.proxyActive ?? 0}::int)`
          : sql`${integrationZaloPersonalModel.auth} - 'proxy' - 'proxyActive'`,
      })
      .where(byIdInWorkspace(props))
      .returning({ lastError: integrationZaloPersonalModel.lastError })
    if (!row) {
      throw notFoundException("Zalo personal account not found")
    }
    if (row.lastError === zaloPersonalListenerErrors.proxyUnreachable) {
      await this.reactivate({ id: props.id, workspaceId: props.workspaceId })
    }
  }

  /**
   * Moves the channel to another proxy of its list (the one in use died and
   * this one answered). Changes only `auth.proxyActive`, and only while the
   * stored list is still the one that was tested (`proxy` blob unchanged):
   * a list the user saved meanwhile wins. The listener sees the change and
   * reopens its socket through the new proxy. Returns whether it changed.
   */
  async switchActiveProxy(props: {
    id: string
    workspaceId: string
    proxy: ZaloPersonalEncryptedProxy
    index: number
  }): Promise<boolean> {
    const rows = await db
      .update(integrationZaloPersonalModel)
      .set({
        auth: sql`${integrationZaloPersonalModel.auth} || jsonb_build_object('proxyActive', ${props.index}::int)`,
      })
      .where(
        and(
          byIdInWorkspace(props),
          sql`${integrationZaloPersonalModel.auth} -> 'proxy' = ${JSON.stringify(props.proxy)}::jsonb`,
        ),
      )
      .returning({ id: integrationZaloPersonalModel.id })
    return rows.length > 0
  }

  /**
   * The scheduled proxy retry found a working proxy: moves the channel to it
   * and connects it again, in one transaction, only while the account is
   * still waiting for that retry. Nothing changes (returns `false`) when,
   * during the test, the user saved another list (`proxy` blob changed), the
   * account stopped for another reason (`lastError` no longer
   * `proxy_unreachable`, e.g. the session expired) or the connection was
   * paused or disconnected (no longer `needs_reauth`).
   */
  async resumeAfterProxyRetry(props: {
    id: string
    workspaceId: string
    proxy: ZaloPersonalEncryptedProxy
    index: number
  }): Promise<boolean> {
    const row = await this.findById(props)
    try {
      await connectionStateService.commitReconnect({
        inboxId: row.inboxId,
        workspaceId: row.workspaceId,
        auth: row.auth as AuthValue,
        writeAuth: async (tx) => {
          // Locks the connection so a pause or disconnect can not slip in
          // between this check and the reconnect below.
          const [connection] = await tx
            .select({ status: connectionModel.status })
            .from(connectionModel)
            .where(
              and(
                eq(connectionModel.workspaceId, row.workspaceId),
                eq(
                  connectionModel.provider,
                  integrationTypes.enum.zaloPersonal,
                ),
                eq(connectionModel.sourceId, row.zaloUserId),
              ),
            )
            .for("update")
          if (connection?.status !== "needs_reauth") {
            throw new ProxyRetryNoLongerDue()
          }
          const updated = await tx
            .update(integrationZaloPersonalModel)
            .set({
              lastError: null,
              auth: sql`${integrationZaloPersonalModel.auth} || jsonb_build_object('proxyActive', ${props.index}::int)`,
            })
            .where(
              and(
                byIdInWorkspace(props),
                eq(
                  integrationZaloPersonalModel.lastError,
                  zaloPersonalListenerErrors.proxyUnreachable,
                ),
                sql`${integrationZaloPersonalModel.auth} -> 'proxy' = ${JSON.stringify(props.proxy)}::jsonb`,
              ),
            )
            .returning({ id: integrationZaloPersonalModel.id })
          if (updated.length === 0) {
            throw new ProxyRetryNoLongerDue()
          }
        },
      })
      return true
    } catch (error) {
      if (error instanceof ProxyRetryNoLongerDue) {
        return false
      }
      throw error
    }
  }

  /**
   * How often the channel's dead proxies are tested again, in minutes, or
   * `null` to never retry (the channel waits for the user).
   */
  async setProxyRetry(props: {
    id: string
    workspaceId: string
    minutes: ZaloPersonalProxyRetryMinutes | null
  }): Promise<void> {
    const rows = await db
      .update(integrationZaloPersonalModel)
      .set({ proxyRetryMinutes: props.minutes })
      .where(byIdInWorkspace(props))
      .returning({ id: integrationZaloPersonalModel.id })
    if (rows.length === 0) {
      throw notFoundException("Zalo personal account not found")
    }
  }

  /**
   * The session can not be used through the channel's proxy (Zalo refused
   * it after the address changed): a QR scan is due.
   */
  async markSessionExpired(props: {
    id: string
    workspaceId: string
  }): Promise<void> {
    await this.markListenerStopped({
      ...props,
      error: zaloPersonalListenerErrors.sessionExpired,
    })
  }

  /**
   * Deletes the row (and with it the stored session) and disconnects the
   * inbox; the `Connection` row stays so a later scan of the same account
   * revives it. The worker's listener drops the account on its next sweep.
   */
  async disconnect(input: {
    workspaceId: string
    id: string
    ownerId: string
    tx?: DatabaseClient
  }): Promise<void> {
    const run = async (client: DatabaseClient) => {
      const [row] = await client
        .delete(integrationZaloPersonalModel)
        .where(
          and(
            eq(integrationZaloPersonalModel.id, input.id),
            eq(integrationZaloPersonalModel.workspaceId, input.workspaceId),
          ),
        )
        .returning({ inboxId: integrationZaloPersonalModel.inboxId })
      if (!row) {
        throw notFoundException("Zalo personal account not found")
      }
      // No listener holds the account any more, so a live old message sync
      // would wait forever.
      await coexistService.tearDownForIntegration({
        workspaceId: input.workspaceId,
        integrationId: input.id,
        channel: "zaloPersonal",
        currentError: "Integration disconnected",
        tx: client,
      })
      await connectionStateService.disconnectInbox({
        inboxId: row.inboxId,
        workspaceId: input.workspaceId,
        ownerId: input.ownerId,
        tx: client,
      })
    }
    if (input.tx) {
      await run(input.tx)
      return
    }
    await db.transaction(run)
  }

  /**
   * The contact for a Zalo user on this account's inbox, created when new
   * (the "Find/Add ZaloUser" step). Safe against a message from the same
   * person creating it at the same moment: the `(inbox, sourceId)` unique
   * key decides, and the loser reads the winner's row.
   */
  async findOrCreateContact(input: {
    workspaceId: string
    inboxId: string
    zaloUserId: string
    firstName?: string
    displayName?: string
    phoneE164?: string
  }): Promise<{ contactId: string; contactInboxId: string; isNew: boolean }> {
    const findExisting = async () => {
      const row = await contactInboxService.findLatestBySource({
        inboxId: input.inboxId,
        sourceId: input.zaloUserId,
        workspaceId: input.workspaceId,
      })
      return row
        ? { contactId: row.contactId, contactInboxId: row.id, isNew: false }
        : null
    }
    const existing = await findExisting()
    if (existing) {
      return existing
    }
    try {
      const { contact, contactInbox } = await createContactWithInbox({
        workspaceId: input.workspaceId,
        source: contactSources.enum.direct,
        phoneUniqueness: "inbox",
        input: {
          inboxId: input.inboxId,
          channel: channelTypes.enum.zaloPersonal,
          contactId: input.zaloUserId,
          phoneNumber: input.phoneE164,
          email: "",
          gender: "unknown",
          firstName: input.firstName,
          displayName: input.displayName,
        },
      })
      return {
        contactId: contact.id,
        contactInboxId: contactInbox.id,
        isNew: true,
      }
    } catch (error) {
      const isRace =
        isUniqueViolationError(error, CONTACT_INBOX_SOURCE_ID_KEY) ||
        (error instanceof ChatbotXException &&
          error.message === CONTACT_ALREADY_ON_INBOX_MESSAGE)
      const winner = isRace ? await findExisting() : null
      if (winner) {
        return winner
      }
      throw error
    }
  }

  /** Accounts per workspace, for limits and the settings list badge. */
  async countByWorkspace(workspaceId: string): Promise<number> {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(integrationZaloPersonalModel)
      .where(eq(integrationZaloPersonalModel.workspaceId, workspaceId))
    return row?.count ?? 0
  }
}

export const integrationZaloPersonalService =
  new IntegrationZaloPersonalService()
