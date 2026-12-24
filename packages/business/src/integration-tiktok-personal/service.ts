import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  and,
  db,
  eq,
  exists,
  findOrFail,
  inArray,
  isUniqueViolationError,
  type SQL,
  sql,
} from "@chatbotx.io/database/client"
import {
  ACTIVE_CONNECTION_STATUSES,
  type ConnectionStatus,
  integrationTypes,
} from "@chatbotx.io/database/partials"
import { connectionRepository } from "@chatbotx.io/database/repositories"
import {
  connectionModel,
  integrationTiktokPersonalModel,
} from "@chatbotx.io/database/schema"
import type { IntegrationTiktokPersonalModel } from "@chatbotx.io/database/types"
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
import { channelDuplicatedException, notFoundException } from "../errors"
import { inboxService } from "../inbox/service"
import { logger } from "../logger"

/**
 * Structural copy of `@chatbotx.io/integration-tiktok-personal`'s auth
 * (business does not depend on integration packages): the TikTok Web
 * session, encrypted.
 */
export type TiktokPersonalIntegrationAuth = {
  authType: "custom"
  tiktokUserId: string
  session: Record<string, unknown>
  proxy?: TiktokPersonalEncryptedProxy
  proxyActive?: number
}

/** The channel's proxy list as stored: an AES-GCM blob, never in clear. */
export type TiktokPersonalEncryptedProxy = Record<string, unknown>

export type TiktokPersonalProfile = {
  displayName: string
  username: string | null
  avatar: string | null
}

/**
 * Why a listener stopped, stored on `IntegrationTiktokPersonal.lastError`:
 * - `session_expired`: TikTok no longer accepts the session (logged out,
 *   expired, sends blocked). A new QR scan is the only fix.
 * - `proxy_unreachable`: none of the channel's proxies answers. Unlike an
 *   expired session the account stays active: the listener keeps retrying
 *   and resumes by itself once a proxy answers again (or the user fixes the
 *   list), and the error clears when it connects.
 */
export const tiktokPersonalListenerErrors = {
  sessionExpired: "session_expired",
  proxyUnreachable: "proxy_unreachable",
} as const
export type TiktokPersonalListenerError =
  (typeof tiktokPersonalListenerErrors)[keyof typeof tiktokPersonalListenerErrors]

const TIKTOK_USER_ID_UNIQUE_CONSTRAINT =
  "IntegrationTiktokPersonal_tiktokUserId_key"

export type TiktokPersonalAccountWithStatus = Pick<
  IntegrationTiktokPersonalModel,
  | "id"
  | "inboxId"
  | "tiktokUserId"
  | "name"
  | "username"
  | "avatar"
  | "lastConnectedAt"
  | "createdAt"
> & {
  lastError: TiktokPersonalListenerError | null
  status: ConnectionStatus
  /**
   * The encrypted proxy blob, for the caller to describe (host and port)
   * server-side. Never send it to a client as is.
   */
  proxy: TiktokPersonalEncryptedProxy | null
  /** Index of the proxy in use in that list; null without one. */
  proxyActive: number | null
}

/** What the worker's listener supervisor needs per connected account. */
export type TiktokPersonalListenTarget = Pick<
  IntegrationTiktokPersonalModel,
  "id" | "workspaceId" | "inboxId" | "tiktokUserId" | "auth"
>

const byIdInWorkspace = (props: { id: string; workspaceId: string }) =>
  and(
    eq(integrationTiktokPersonalModel.id, props.id),
    eq(integrationTiktokPersonalModel.workspaceId, props.workspaceId),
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
            integrationTiktokPersonalModel.workspaceId,
          ),
          eq(connectionModel.provider, integrationTypes.enum.tiktokPersonal),
          eq(
            connectionModel.sourceId,
            integrationTiktokPersonalModel.tiktokUserId,
          ),
          inArray(connectionModel.status, [...ACTIVE_CONNECTION_STATUSES]),
        ),
      ),
  )

class IntegrationTiktokPersonalService extends BaseService {
  /**
   * Accounts whose connection is active, for the listener supervisor. A
   * paused, disconnected or `needs_reauth` account is never listened to.
   * Ordered by id so supervisors scan in a stable order.
   */
  async listListenTargets(props: {
    limit: number
  }): Promise<TiktokPersonalListenTarget[]> {
    return await db
      .select({
        id: integrationTiktokPersonalModel.id,
        workspaceId: integrationTiktokPersonalModel.workspaceId,
        inboxId: integrationTiktokPersonalModel.inboxId,
        tiktokUserId: integrationTiktokPersonalModel.tiktokUserId,
        auth: integrationTiktokPersonalModel.auth,
      })
      .from(integrationTiktokPersonalModel)
      .where(activeConnectionExists())
      .orderBy(integrationTiktokPersonalModel.id)
      .limit(props.limit)
  }

  /**
   * The workspace's accounts with their connection state, for the settings
   * list and the public API. `auth` is never selected whole: only its
   * encrypted proxy blob, which the caller describes as host and port.
   */
  async listWithStatus(props: {
    workspaceId: string
    id?: string
  }): Promise<TiktokPersonalAccountWithStatus[]> {
    const rows = await db
      .select({
        id: integrationTiktokPersonalModel.id,
        inboxId: integrationTiktokPersonalModel.inboxId,
        tiktokUserId: integrationTiktokPersonalModel.tiktokUserId,
        name: integrationTiktokPersonalModel.name,
        username: integrationTiktokPersonalModel.username,
        avatar: integrationTiktokPersonalModel.avatar,
        lastError: integrationTiktokPersonalModel.lastError,
        lastConnectedAt: integrationTiktokPersonalModel.lastConnectedAt,
        createdAt: integrationTiktokPersonalModel.createdAt,
        status: connectionModel.status,
        proxy: sql<TiktokPersonalEncryptedProxy | null>`${integrationTiktokPersonalModel.auth} -> 'proxy'`,
        proxyActive: sql<
          number | null
        >`(${integrationTiktokPersonalModel.auth} ->> 'proxyActive')::int`,
      })
      .from(integrationTiktokPersonalModel)
      .leftJoin(
        connectionModel,
        and(
          eq(
            connectionModel.workspaceId,
            integrationTiktokPersonalModel.workspaceId,
          ),
          eq(connectionModel.provider, integrationTypes.enum.tiktokPersonal),
          eq(
            connectionModel.sourceId,
            integrationTiktokPersonalModel.tiktokUserId,
          ),
        ),
      )
      .where(
        and(
          eq(integrationTiktokPersonalModel.workspaceId, props.workspaceId),
          ...(props.id
            ? [eq(integrationTiktokPersonalModel.id, props.id)]
            : []),
        ),
      )
      .orderBy(integrationTiktokPersonalModel.createdAt)
    return rows.map((row) => ({
      ...row,
      lastError: row.lastError as TiktokPersonalListenerError | null,
      status: row.status ?? "disconnected",
    }))
  }

  async getWithStatus(props: {
    workspaceId: string
    id: string
  }): Promise<TiktokPersonalAccountWithStatus> {
    const [row] = await this.listWithStatus(props)
    if (!row) {
      throw notFoundException("TikTok personal account not found")
    }
    return row
  }

  findById(props: { id: string; workspaceId: string }) {
    return findOrFail({
      table: integrationTiktokPersonalModel,
      where: { id: props.id, workspaceId: props.workspaceId },
      message: "TikTok personal account not found",
    })
  }

  /**
   * An account whose Connection is active. A disconnected, paused or expired
   * account keeps its row (and session), which must not be used to act for
   * it.
   */
  private async findActive(
    where: SQL | undefined,
  ): Promise<IntegrationTiktokPersonalModel> {
    const [row] = await db
      .select()
      .from(integrationTiktokPersonalModel)
      .where(and(where, activeConnectionExists()))
      .limit(1)
    if (!row) {
      throw notFoundException(
        "TikTok personal account not found or not connected",
      )
    }
    return row
  }

  findActiveById(props: { id: string; workspaceId: string }) {
    return this.findActive(byIdInWorkspace(props))
  }

  findByInboxIdForWorkspace(props: { inboxId: string; workspaceId: string }) {
    return this.findActive(
      and(
        eq(integrationTiktokPersonalModel.inboxId, props.inboxId),
        eq(integrationTiktokPersonalModel.workspaceId, props.workspaceId),
      ),
    )
  }

  async findByTiktokUserId(
    tiktokUserId: string,
  ): Promise<IntegrationTiktokPersonalModel | null> {
    const row = await db.query.integrationTiktokPersonalModel.findFirst({
      where: { tiktokUserId },
    })
    return row ?? null
  }

  /**
   * Stores a session from a QR scan. A new account opens a new inbox; the
   * account this workspace already has (expired, disconnected or even still
   * connected) gets the new session and is connected again, so a re-scan
   * never makes a second inbox. An account held by another workspace is
   * refused: two listeners on one account would answer every message twice.
   */
  async connectFromQr(input: {
    workspaceId: string
    ownerId: string
    actorUserId: string
    tiktokUserId: string
    auth: TiktokPersonalIntegrationAuth
    profile: TiktokPersonalProfile
  }): Promise<{
    integrationId: string
    inboxId: string
    reconnected: boolean
  }> {
    const existing = await this.findByTiktokUserId(input.tiktokUserId)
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
      if (isUniqueViolationError(error, TIKTOK_USER_ID_UNIQUE_CONSTRAINT)) {
        throw channelDuplicatedException()
      }
      throw error
    }
  }

  private async replaceSession(input: {
    row: IntegrationTiktokPersonalModel
    auth: TiktokPersonalIntegrationAuth
    profile: TiktokPersonalProfile
  }): Promise<void> {
    const { row, auth, profile } = input
    await connectionStateService.commitReconnect({
      inboxId: row.inboxId,
      workspaceId: row.workspaceId,
      auth: auth as AuthValue,
      writeAuth: async (tx) => {
        await tx
          .update(integrationTiktokPersonalModel)
          .set({
            auth,
            name: profile.displayName,
            username: profile.username,
            avatar: profile.avatar,
            lastError: null,
          })
          .where(byIdInWorkspace(row))
      },
    })
  }

  private async connectNew(input: {
    workspaceId: string
    ownerId: string
    actorUserId: string
    tiktokUserId: string
    auth: TiktokPersonalIntegrationAuth
    profile: TiktokPersonalProfile
  }): Promise<{ integrationId: string; inboxId: string }> {
    const { workspaceId, ownerId, tiktokUserId, auth, profile } = input
    const quotaConsumption: ConnectionQuotaConsumption = {
      consumed: false,
      workspaceUsageIncremented: false,
    }
    return await withQuotaCompensation(
      { ownerId, quotaConsumption, context: { provider: "tiktokPersonal" } },
      () =>
        db.transaction(async (tx) => {
          if (
            await inboxService.isConnected({
              tx,
              channel: integrationTypes.enum.tiktokPersonal,
              sourceId: tiktokUserId,
              workspaceId,
            })
          ) {
            throw channelDuplicatedException()
          }
          // Present when this account was connected here before and its row
          // removed on disconnect: the Connection row is revived.
          const existingConnection =
            await connectionRepository.findByProviderSourceId(
              {
                workspaceId,
                provider: "tiktokPersonal",
                sourceId: tiktokUserId,
              },
              tx,
            )
          const { inbox } = await inboxService.create({
            tx,
            ownerId,
            data: {
              workspaceId,
              name: profile.displayName,
              channel: integrationTypes.enum.tiktokPersonal,
              sourceId: tiktokUserId,
            },
            skipQuota: true,
          })
          await upsertConnectionRow({
            tx,
            workspaceId,
            provider: "tiktokPersonal",
            kind: "channel",
            descriptor: {
              sourceId: tiktokUserId,
              displayName: profile.displayName,
            },
            auth: auth as AuthValue,
            extraConfig: {},
            existing: existingConnection,
            store: CONNECTION_STORE_BINDINGS.tiktokPersonal as NonNullable<
              (typeof CONNECTION_STORE_BINDINGS)["tiktokPersonal"]
            >,
            ownerId,
            quotaConsumption,
            actorUserId: input.actorUserId,
            inboxId: inbox.id,
          })
          // Profile fields the generic binding does not own.
          const [integration] = await tx
            .update(integrationTiktokPersonalModel)
            .set({
              name: profile.displayName,
              username: profile.username,
              avatar: profile.avatar,
              lastError: null,
            })
            .where(
              and(
                eq(integrationTiktokPersonalModel.inboxId, inbox.id),
                eq(integrationTiktokPersonalModel.workspaceId, workspaceId),
              ),
            )
            .returning({ id: integrationTiktokPersonalModel.id })
          if (!integration) {
            throw new Error(
              `integrationTiktokPersonalService.connect: row missing for inbox ${inbox.id}`,
            )
          }
          return { integrationId: integration.id, inboxId: inbox.id }
        }),
    )
  }

  /**
   * "Reconnect" without a QR scan: makes the account active again with the
   * session it already has. The caller verifies the session with TikTok
   * first; a dead one needs a QR scan instead.
   */
  async reactivate(props: { id: string; workspaceId: string }): Promise<void> {
    const row = await this.findById(props)
    await connectionStateService.commitReconnect({
      inboxId: row.inboxId,
      workspaceId: row.workspaceId,
      auth: row.auth as AuthValue,
      writeAuth: async (tx) => {
        await tx
          .update(integrationTiktokPersonalModel)
          .set({ lastError: null })
          .where(byIdInWorkspace(row))
      },
    })
  }

  /** The listener is up: clears the last error, records when. */
  async markListening(props: { id: string; workspaceId: string }) {
    await db
      .update(integrationTiktokPersonalModel)
      .set({ lastError: null, lastConnectedAt: new Date() })
      .where(byIdInWorkspace(props))
  }

  /**
   * The listener stopped for a reason only the user can fix: the account
   * leaves the active set (so no supervisor keeps retrying) and the inbox
   * shows as needing a reconnect.
   */
  async markListenerStopped(props: {
    id: string
    workspaceId: string
    error: TiktokPersonalListenerError
  }): Promise<void> {
    const [row] = await db
      .update(integrationTiktokPersonalModel)
      .set({ lastError: props.error })
      .where(byIdInWorkspace(props))
      .returning({ tiktokUserId: integrationTiktokPersonalModel.tiktokUserId })
    if (!row) {
      logger.warn(
        { integrationId: props.id, workspaceId: props.workspaceId },
        "TikTok personal listener stopped for an account that no longer exists",
      )
      return
    }
    await connectionStateService.markUnhealthyByIdentifier({
      provider: "tiktokPersonal",
      identifier: row.tiktokUserId,
      workspaceId: props.workspaceId,
      reason: "token_revoked",
    })
  }

  /**
   * None of the channel's proxies answers. Only records it: the account stays
   * active and its listener keeps retrying, so it resumes by itself once a
   * proxy answers again; `markListening` clears it.
   */
  async markProxyUnreachable(props: {
    id: string
    workspaceId: string
  }): Promise<void> {
    await db
      .update(integrationTiktokPersonalModel)
      .set({ lastError: tiktokPersonalListenerErrors.proxyUnreachable })
      .where(byIdInWorkspace(props))
  }

  /**
   * Sets the channel's own proxy list: `proxy` is the list already encrypted
   * for this account, `proxyActive` the index of the one to use. Changes
   * only `auth.proxy` and `auth.proxyActive`, in one statement, so a QR scan
   * landing at the same time keeps its session. A list is required: a
   * channel never goes back to the server's own address. Clears a
   * `proxy_unreachable` error, which was about the old list.
   */
  async setProxy(props: {
    workspaceId: string
    id: string
    proxy: TiktokPersonalEncryptedProxy
    proxyActive: number
  }): Promise<void> {
    const [row] = await db
      .update(integrationTiktokPersonalModel)
      .set({
        auth: sql`${integrationTiktokPersonalModel.auth} || jsonb_build_object('proxy', ${JSON.stringify(props.proxy)}::jsonb, 'proxyActive', ${props.proxyActive}::int)`,
        lastError: sql`CASE WHEN ${integrationTiktokPersonalModel.lastError} = ${tiktokPersonalListenerErrors.proxyUnreachable} THEN NULL ELSE ${integrationTiktokPersonalModel.lastError} END`,
      })
      .where(byIdInWorkspace(props))
      .returning({ id: integrationTiktokPersonalModel.id })
    if (!row) {
      throw notFoundException("TikTok personal account not found")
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
    proxy: TiktokPersonalEncryptedProxy
    index: number
  }): Promise<boolean> {
    const rows = await db
      .update(integrationTiktokPersonalModel)
      .set({
        auth: sql`${integrationTiktokPersonalModel.auth} || jsonb_build_object('proxyActive', ${props.index}::int)`,
      })
      .where(
        and(
          byIdInWorkspace(props),
          sql`${integrationTiktokPersonalModel.auth} -> 'proxy' = ${JSON.stringify(props.proxy)}::jsonb`,
        ),
      )
      .returning({ id: integrationTiktokPersonalModel.id })
    return rows.length > 0
  }

  /** A send or check found the session dead: a QR scan is due. */
  async markSessionExpired(props: {
    id: string
    workspaceId: string
  }): Promise<void> {
    await this.markListenerStopped({
      ...props,
      error: tiktokPersonalListenerErrors.sessionExpired,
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
        .delete(integrationTiktokPersonalModel)
        .where(byIdInWorkspace(input))
        .returning({ inboxId: integrationTiktokPersonalModel.inboxId })
      if (!row) {
        throw notFoundException("TikTok personal account not found")
      }
      // No listener holds the account any more, so a live old message sync
      // would wait forever.
      await coexistService.tearDownForIntegration({
        workspaceId: input.workspaceId,
        integrationId: input.id,
        channel: "tiktokPersonal",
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

  /** Accounts per workspace, for limits and the settings list badge. */
  async countByWorkspace(workspaceId: string): Promise<number> {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(integrationTiktokPersonalModel)
      .where(eq(integrationTiktokPersonalModel.workspaceId, workspaceId))
    return row?.count ?? 0
  }
}

export const integrationTiktokPersonalService =
  new IntegrationTiktokPersonalService()
