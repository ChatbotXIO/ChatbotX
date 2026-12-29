import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import {
  CONNECTION_TO_INBOX_DISCONNECT_REASON,
  type ConnectionStatus,
  type ConnectionStatusReason,
  type IntegrationType,
  inboxStatuses,
  isProviderOffboardedConnection,
  type ProviderAccountEventKind,
} from "@chatbotx.io/database/partials"
import {
  aiHandoverBulkRunRepository,
  aiHandoverSettingsRepository,
  type ConnectionListInput,
  connectionRepository,
  inboxRepository,
} from "@chatbotx.io/database/repositories"
import type { connectionModel } from "@chatbotx.io/database/schema"
import type { ConnectionModel } from "@chatbotx.io/database/types"
import type { AuthValue } from "@chatbotx.io/sdk"
import { markConnectionAccountsDue } from "../ads-attention/health-due"
import { BaseService } from "../base.service"
import {
  releaseParkedChannelPostSync,
  resetChannelPostSyncAfterAuthChange,
} from "../channel-post/sync-reset"
import {
  ChatbotXException,
  channelLimitReachedException,
  limitReachedFor,
} from "../errors"
import { inboxService } from "../inbox/service"
import { logger } from "../logger"
import { quotaEnforcementService } from "../quota-enforcement/service"
import { resourceDeletionLogService } from "../resource-deletion-log/service"
import { workspaceMemberService } from "../workspace-member/service"
import { workspaceUsageService } from "../workspace-usage/service"
import { authExpiresAtOf } from "./auth-expiry"
import {
  type ConnectionSendDecision,
  decideProviderEventOrder,
  PROVIDER_ACCOUNT_EVENT_STRATEGY,
  type ProviderEventOrder,
  resolveConnectionSendDecision,
} from "./provider-account-events"
import {
  type ConnectionEvent,
  isActiveConnectionStatus,
  transitionConnection,
} from "./state"

/**
 * Provider event times have one-second resolution, so a stamp finer than that
 * would make a provider event from the same second look older than it.
 */
const floorToSecond = (date: Date): Date =>
  new Date(Math.floor(date.getTime() / 1000) * 1000)

class ConnectionNotFoundException extends ChatbotXException {
  constructor(id: string) {
    super(`Connection ${id} not found`, "notFound", 404)
  }
}

export type ConnectionQuotaConsumption =
  | {
      consumed: false
      workspaceId?: undefined
      workspaceUsageIncremented: false
    }
  | {
      consumed: true
      workspaceId: string
      workspaceUsageIncremented: boolean
    }

/** A `channels` quota release a `transition` call decided on but has not yet executed — see `transition`'s `pendingRelease` handshake and `releasePendingQuota`. */
export type PendingQuotaRelease = { ownerId: string; workspaceId: string }

/** Where a deferred release is parked until the owning transaction commits. */
export type PendingQuotaReleaseRef = { current: PendingQuotaRelease | null }

/** A fresh, empty {@link PendingQuotaReleaseRef}. */
export const createPendingRelease = (): PendingQuotaReleaseRef => ({
  current: null,
})

type DisconnectInboxInput = {
  inboxId: string
  workspaceId: string
  ownerId: string
  tx?: DatabaseClient
  /**
   * With `tx`: receives the `channels` release instead of it running inline,
   * so the caller can run it (`releasePendingQuota`) once its own transaction
   * has committed. Without it, a caller-owned `tx` that later rolls back would
   * have already given the unit back.
   */
  pendingRelease?: PendingQuotaReleaseRef
}

/** `tx` / `pendingRelease` a disconnect path accepts when a caller owns the transaction. */
export type DisconnectTransactionScope = {
  tx?: DatabaseClient
  pendingRelease?: PendingQuotaReleaseRef
}

/** What the deletion log snapshots about a channel at the moment a user removes it. */
type ChannelDeletionSnapshot = {
  inboxId: string
  workspaceId: string
  channelType?: string
  name: string
}

const legacyChannelSnapshot = (
  inbox: { id: string; name: string; channel: string },
  workspaceId: string,
): ChannelDeletionSnapshot => ({
  inboxId: inbox.id,
  workspaceId,
  channelType: inbox.channel,
  name: inbox.name,
})

const writeChannelDeletionLog = (
  channel: ChannelDeletionSnapshot,
  tx: DatabaseClient,
): Promise<void> =>
  resourceDeletionLogService.recordRequest({
    resource: {
      type: "channel",
      id: channel.inboxId,
      workspaceId: channel.workspaceId,
      subtype: channel.channelType,
      name: channel.name,
    },
    status: "completed",
    tx,
  })

/**
 * How `releaseQuotaEdge` treats the display-only `WorkspaceUsage` counter:
 * `decrement` - a real release (Redis + durable row); `rollback` - the row was
 * written on a transaction that rolled back, so only Redis is undone; `skip` -
 * the usage increment never ran.
 */
type WorkspaceUsageRelease = "decrement" | "rollback" | "skip"

/**
 * DB-backed reads/writes over the `Connection` table plus its `Inbox`
 * legacy-status mirror. Deliberately **registry-free** — it never imports
 * `@chatbotx.io/connections` — so it stays safe to call from `markOffline`
 * hooks and webhook handlers that must not pull in the full provider
 * registry's module graph. Registry-aware orchestration (provider
 * `disconnect`/`webhook.unsubscribe` calls and store-binding CRUD) lives in
 * `ConnectionService`, which calls this service for the state transition.
 *
 * The `Inbox.status`/`disconnectReason` mirror is maintained here because
 * existing channel-status reads and the trial-expiry banner depend on it.
 * Provider-specific legacy mirrors and dashboard notifications stay owned by
 * their respective integrations and event producers.
 */
class ConnectionStateService extends BaseService {
  async list(input: ConnectionListInput) {
    const [data, count] = await Promise.all([
      connectionRepository.list(input),
      connectionRepository.count(input),
    ])
    return { data, count }
  }

  async getForWorkspace(input: {
    id: string
    workspaceId: string
  }): Promise<ConnectionModel | undefined> {
    return await connectionRepository.findByIdForWorkspace(input)
  }

  /** `PATCH /v1/connections/{id}` — the only field this route may change; provider config stays on provider-specific routes. */
  async updateDisplayName(input: {
    id: string
    workspaceId: string
    displayName: string
    tx?: DatabaseClient
  }): Promise<ConnectionModel | undefined> {
    const lookup = {
      id: input.id,
      workspaceId: input.workspaceId,
    }
    const existing = input.tx
      ? await connectionRepository.findByIdForWorkspace(lookup, input.tx)
      : await connectionRepository.findByIdForWorkspace(lookup)
    if (!existing) {
      return
    }

    const update = {
      id: existing.id,
      workspaceId: existing.workspaceId,
      values: { displayName: input.displayName },
    }
    return input.tx
      ? await connectionRepository.update(update, input.tx)
      : await connectionRepository.update(update)
  }

  /**
   * Disconnects the connection mirroring an inbox, or preserves the legacy
   * inbox-only path for rows not yet backfilled into `Connection`.
   */
  async disconnectInbox(input: DisconnectInboxInput): Promise<void> {
    const connection = await connectionRepository.findByInboxId(
      { inboxId: input.inboxId },
      input.tx,
    )
    if (connection && connection.workspaceId !== input.workspaceId) {
      throw new ConnectionNotFoundException(input.inboxId)
    }
    if (connection) {
      await this.transition({
        connectionId: connection.id,
        event: "user.disconnect",
        ownerId: input.ownerId,
        tx: input.tx,
        pendingRelease: input.pendingRelease,
      })
      return
    }
    await this.disconnectLegacyInbox(input)
  }

  /**
   * Runs `work` in the caller's transaction, or in a new one it owns. When it
   * owns the transaction it releases the deferred `channels` unit only after
   * the commit. When the caller supplies `tx`, the caller's `pendingRelease`
   * (if any) receives the release and the caller runs `releasePendingQuota`.
   */
  async runDisconnectInTransaction(
    scope: DisconnectTransactionScope,
    work: (
      client: DatabaseClient,
      pendingRelease: PendingQuotaReleaseRef | undefined,
    ) => Promise<void>,
  ): Promise<void> {
    if (scope.tx) {
      await work(scope.tx, scope.pendingRelease)
      return
    }
    const pendingRelease = createPendingRelease()
    await db.transaction((client) => work(client, pendingRelease))
    await this.releasePendingQuota(pendingRelease.current)
  }

  /**
   * A user removing a channel is logged; the system acting on it
   * (`teardown.*`: trial expiry, suspension, workspace purge) is not. Runs only
   * for a real transition, so repeating a disconnect writes nothing.
   */
  private async logUserChannelDisconnect(
    connection: ConnectionModel,
    tx: DatabaseClient,
  ): Promise<void> {
    if (connection.kind !== "channel" || !connection.inboxId) {
      return
    }
    await writeChannelDeletionLog(
      {
        inboxId: connection.inboxId,
        workspaceId: connection.workspaceId,
        channelType: connection.channel ?? undefined,
        name: connection.displayName,
      },
      tx,
    )
  }

  /**
   * The inbox-only path for rows not yet backfilled into `Connection`. It keeps
   * `inboxService.disconnect` exactly as it was — that method releases quota
   * before any surrounding transaction commits, so no new transaction is opened
   * around it — and only adds the log.
   */
  private async disconnectLegacyInbox(
    input: DisconnectInboxInput,
  ): Promise<void> {
    if (input.tx) {
      await this.disconnectLegacyInboxInTransaction(input, input.tx)
      return
    }
    await this.disconnectLegacyInboxWithoutTransaction(input)
  }

  /**
   * The inbox row is locked, so a repeat or concurrent disconnect of an already
   * disconnected inbox logs nothing, and the log commits (or rolls back) with
   * the caller's transaction.
   */
  private async disconnectLegacyInboxInTransaction(
    input: DisconnectInboxInput,
    tx: DatabaseClient,
  ): Promise<void> {
    const { inboxId, workspaceId } = input
    const inbox = await inboxRepository.findByIdForUpdate(
      { id: inboxId, workspaceId },
      tx,
    )

    await inboxService.disconnect({ ...input, reason: "manual" })

    if (inbox && inbox.status !== inboxStatuses.enum.disconnected) {
      await writeChannelDeletionLog(
        legacyChannelSnapshot(inbox, workspaceId),
        tx,
      )
    }
  }

  /**
   * Nothing to lock the inbox with, so its status is read first and the log is
   * written after the disconnect, best effort: a failed write is logged and
   * never fails a disconnect that already took effect.
   */
  private async disconnectLegacyInboxWithoutTransaction(
    input: DisconnectInboxInput,
  ): Promise<void> {
    const { inboxId, workspaceId } = input
    const [inbox] = await inboxRepository.listIdentitiesByIds({
      workspaceId,
      ids: [inboxId],
    })

    await inboxService.disconnect({ ...input, reason: "manual" })

    if (!inbox || inbox.status === inboxStatuses.enum.disconnected) {
      return
    }
    try {
      await writeChannelDeletionLog(
        legacyChannelSnapshot(inbox, workspaceId),
        db,
      )
    } catch (err) {
      logger.error(
        { err, inboxId, workspaceId },
        "resource-deletion-log: failed to record a channel deletion",
      )
    }
  }

  /**
   * Reconnect counterpart of {@link disconnectInbox}: after a reconnect
   * flow (OAuth re-authorize or re-pasted credential) saves fresh auth onto
   * the satellite row, call this to re-consume `channels` quota (the
   * `connect.completed` edge, same event a fresh connect uses) and mirror
   * `Inbox.status` back to `connected` — the FSM handles reviving from
   * `needs_reauth`/`disconnected`/`paused` alike. A row not yet backfilled
   * into `Connection` only gets its `Inbox.status` restored (no quota to
   * consume); the reconnect flow's own satellite write already restored its
   * auth.
   */
  async reconnectInbox(input: {
    inboxId: string
    workspaceId: string
    authExpiresAt?: Date | null
    tx?: DatabaseClient
    /**
     * Supplied by a caller that owns `tx` and may still fail AFTER this
     * returns (e.g. at COMMIT) — it compensates from its own catch via
     * `compensateQuotaConsumption`. Omitted: tracked locally, where only a
     * failure inside `transition` itself can be compensated.
     */
    quotaConsumption?: ConnectionQuotaConsumption
    /** Quota owner already resolved by the caller (skips the lookup here). */
    ownerId?: string
  }): Promise<void> {
    const connection = await connectionRepository.findByInboxId(
      { inboxId: input.inboxId },
      input.tx,
    )
    if (!connection) {
      await this.reconnectOrphanInbox(input)
      return
    }
    if (connection.workspaceId !== input.workspaceId) {
      throw new ConnectionNotFoundException(input.inboxId)
    }
    const ownerId =
      input.ownerId ??
      (await workspaceMemberService.findOwnerUserIdByWorkspaceId({
        workspaceId: input.workspaceId,
      }))
    // `connect.completed` may consume one `channels` quota unit reviving an
    // inactive connection. The quota check itself lives in Redis, outside
    // any SQL transaction, so a later rollback of a caller-owned `input.tx`
    // would not undo it on its own — `transition`'s caller-tx guard requires
    // this explicit tracking so it can be compensated below instead.
    const quotaConsumption: ConnectionQuotaConsumption =
      input.quotaConsumption ?? {
        consumed: false,
        workspaceUsageIncremented: false,
      }
    try {
      await this.transition({
        connectionId: connection.id,
        event: "connect.completed",
        ownerId,
        values: { authExpiresAt: input.authExpiresAt ?? null, lastError: null },
        tx: input.tx,
        quotaConsumption,
      })
    } catch (err) {
      await this.compensateIfConsumed(ownerId, quotaConsumption, {
        inboxId: input.inboxId,
        workspaceId: input.workspaceId,
      })
      throw err
    }
  }

  /**
   * `reconnectInbox` for an orphan channel (satellite row and inbox, no
   * `Connection`): the fresh token is already saved, so restore `Inbox.status`
   * too, or the user reconnects and the channel stays disconnected.
   *
   * Quota depends on how the inbox got here. `token_revoked` (see
   * `markLegacyInboxUnhealthy`) never released its unit, so the mirror alone is
   * right. Every other disconnect reason went through `inboxService.disconnect`,
   * which released the unit: reviving without consuming one again would bypass
   * the channel limit, so those go through the limit-checked resume. A `null`
   * reason (an inbox disconnected before the column existed) counts as released
   * too: consuming one unit too many is corrected by the reconcile, while
   * reviving for free would let the owner (or a reseller pool) exceed its limit.
   */
  private async reconnectOrphanInbox(input: {
    inboxId: string
    workspaceId: string
    tx?: DatabaseClient
    quotaConsumption?: ConnectionQuotaConsumption
    ownerId?: string
  }): Promise<void> {
    const inbox = await inboxRepository.findById({
      id: input.inboxId,
      tx: input.tx,
    })
    if (inbox && inbox.workspaceId !== input.workspaceId) {
      throw new ConnectionNotFoundException(input.inboxId)
    }

    const quotaReleased =
      inbox?.status === inboxStatuses.enum.disconnected &&
      inbox.disconnectReason !== "token_revoked"
    if (quotaReleased) {
      const ownerId =
        input.ownerId ??
        (await workspaceMemberService.findOwnerUserIdByWorkspaceId({
          workspaceId: input.workspaceId,
        }))
      if (!ownerId) {
        throw new ConnectionNotFoundException(input.inboxId)
      }
      await inboxService.resumeTenantSuspended({
        inboxId: input.inboxId,
        workspaceId: input.workspaceId,
        ownerId,
        tx: input.tx,
      })
      if (input.quotaConsumption) {
        // Lets a caller that owns `tx` hand the unit back if its COMMIT fails.
        Object.assign(input.quotaConsumption, {
          consumed: true,
          workspaceId: input.workspaceId,
          workspaceUsageIncremented: true,
        })
      }
      return
    }

    const mirror = (tx: DatabaseClient) =>
      this.mirrorInboxStatus({
        inboxId: input.inboxId,
        workspaceId: input.workspaceId,
        to: "connected",
        reason: null,
        tx,
      })
    if (input.tx) {
      await mirror(input.tx)
    } else {
      await db.transaction(mirror)
    }
  }

  /**
   * Releases a quota reservation `quotaConsumption` tracked after a
   * caller-owned transaction failed. Takes `quotaConsumption` as a fresh
   * parameter (not a closed-over local) so its discriminant narrows
   * normally here — a `const` bound directly to an object literal at its
   * declaration site keeps TypeScript's control-flow analysis pinned to
   * that literal's branch for the rest of the declaring function, even
   * after a callee mutates it by reference.
   */
  private async compensateIfConsumed(
    ownerId: string | undefined,
    quotaConsumption: ConnectionQuotaConsumption,
    context: Record<string, unknown>,
  ): Promise<void> {
    if (!(quotaConsumption.consumed && ownerId)) {
      return
    }
    try {
      await this.compensateQuotaConsumption({
        ownerId,
        workspaceId: quotaConsumption.workspaceId,
        workspaceUsageIncremented: quotaConsumption.workspaceUsageIncremented,
      })
      // Reset so an outer catch holding the same tracker cannot release twice.
      Object.assign(quotaConsumption, {
        consumed: false,
        workspaceId: undefined,
        workspaceUsageIncremented: false,
      })
    } catch (compensationErr) {
      logger.error(
        { err: compensationErr, ...context },
        "reconnectInbox: quota compensation failed",
      )
    }
  }

  /**
   * Writes re-authorized satellite auth (via the caller-supplied
   * `writeAuth`) and restores the matching inbox connection in one
   * transaction, so a failure inside `reconnectInbox` (e.g. a channel-limit
   * re-check) rolls back the auth write too, instead of leaving the
   * satellite row re-authorized while the Connection/Inbox state stays
   * stale.
   */
  async commitReconnect(input: {
    inboxId: string
    workspaceId: string
    auth: AuthValue
    /**
     * Takes locks that must precede the Connection row's (the one lock order
     * is credential, then Connection, then the channel's own row), e.g. the
     * credential a System User Page is bound to.
     */
    lockFirst?: (tx: DatabaseClient) => Promise<void>
    writeAuth: (tx: DatabaseClient) => Promise<void>
  }): Promise<void> {
    // Owned here, not inside `reconnectInbox`: a COMMIT failure happens after
    // `reconnectInbox` has already returned with the quota consumed, so only
    // this frame can still see the tracker and hand the slot back. The owner
    // is resolved once up front so that hand-back never depends on a second
    // lookup succeeding.
    const ownerId = await workspaceMemberService.findOwnerUserIdByWorkspaceId({
      workspaceId: input.workspaceId,
    })
    const quotaConsumption: ConnectionQuotaConsumption = {
      consumed: false,
      workspaceUsageIncremented: false,
    }
    try {
      await db.transaction(async (tx) => {
        await input.lockFirst?.(tx)
        // Connection before the channel's own row, as a disconnect locks them:
        // the reverse order deadlocks against one.
        const connection = await connectionRepository.findByInboxId(
          { inboxId: input.inboxId },
          tx,
        )
        if (connection) {
          await connectionRepository.findByIdForUpdateById(
            { id: connection.id },
            tx,
          )
        }
        await input.writeAuth(tx)
        // A post sync that failed on the old authorisation (or was parked as
        // not connected) is due again; same tx as the auth write.
        await resetChannelPostSyncAfterAuthChange(
          { inboxId: input.inboxId, workspaceId: input.workspaceId },
          tx,
        )
        await this.reconnectInbox({
          inboxId: input.inboxId,
          workspaceId: input.workspaceId,
          authExpiresAt: authExpiresAtOf(input.auth),
          tx,
          quotaConsumption,
          ownerId,
        })
      })
    } catch (err) {
      await this.compensateIfConsumed(ownerId, quotaConsumption, {
        inboxId: input.inboxId,
        workspaceId: input.workspaceId,
        stage: "commitReconnect",
      })
      throw err
    }
  }

  /**
   * Applies one FSM event to an existing `Connection` row: computes the next
   * status via the pure `transitionConnection` (`./state.ts`), writes it,
   * mirrors `Inbox.status`/`disconnectReason` when the connection is
   * inbox-bound, and consumes one `channels` quota unit at an inactive-to-active
   * edge. A release at an active-to-inactive edge is best-effort: it is skipped
   * with a warning when no quota owner remains, and a release failure never
   * rolls back the status write (the nightly reconcile self-heals).
   */
  async transition(input: {
    connectionId: string
    event: ConnectionEvent
    reason?: ConnectionStatusReason
    /** Required for channel quota consumption; ownerless release is best-effort. */
    ownerId?: string
    values?: Pick<
      typeof connectionModel.$inferInsert,
      "authExpiresAt" | "lastError" | "providerEventAt" | "providerEventKind"
    >
    tx?: DatabaseClient
    /** Required for a quota-consuming transition inside a caller-owned transaction. */
    quotaConsumption?: ConnectionQuotaConsumption
    /**
     * Caller-owned-transaction opt-in for a release-edge transition: when
     * supplied alongside `tx`, a release this transition decides on is
     * stashed here instead of firing immediately — `tx`'s owner must
     * release it (via `releasePendingQuota`) only once ITS OWN transaction
     * has actually committed; otherwise a later statement in that same
     * transaction rolling back would under-count the release. Omitted →
     * this transition keeps releasing immediately once its own DB work
     * resolves.
     */
    pendingRelease?: PendingQuotaReleaseRef
  }): Promise<ConnectionModel> {
    const quotaConsumption: ConnectionQuotaConsumption =
      input.quotaConsumption ?? {
        consumed: false,
        workspaceUsageIncremented: false,
      }
    // A completed (re)connect is the newest thing that happened to the
    // account: record it so a provider event delivered late, from before the
    // reconnect, resolves as stale instead of undoing it — also when the row
    // was already connected and the status does not change. Evaluated after the
    // row lock is held and always strictly after any event already recorded, so
    // it can never move an earlier event's time ahead of the reconnect.
    const connectEventValues = (existing: ConnectionModel) => {
      if (input.event !== "connect.completed") {
        return {}
      }
      const now = floorToSecond(new Date())
      const recordedAt = existing.providerEventAt
      return {
        providerEventAt:
          recordedAt && recordedAt >= now
            ? new Date(recordedAt.getTime() + 1000)
            : now,
        providerEventKind: "reconnected" as const,
      }
    }
    type RunResult = {
      updated: ConnectionModel
      /** A release this transition decided on but has not yet executed — see below. */
      pendingRelease: PendingQuotaRelease | null
    }
    // Set when the connection turns usable or unusable (active <-> not active).
    let usabilityChange: {
      workspaceId: string
      provider: IntegrationType
    } | null = null
    const run = async (client: DatabaseClient): Promise<RunResult> => {
      // Row-locked (not the relational `findById`): two concurrent
      // `transition` calls on the same connection must serialize here so
      // only one of them reads the pre-transition status and decides the
      // quota edge — otherwise both can observe the same `existing.status`
      // and each consume (or release) a `channels` quota unit for what is
      // really a single state change.
      const existing = await connectionRepository.findByIdForUpdateById(
        { id: input.connectionId },
        client,
      )
      if (!existing) {
        throw new ConnectionNotFoundException(input.connectionId)
      }

      const result = transitionConnection({
        from: existing.status,
        fromReason: existing.statusReason,
        event: input.event,
        reason: input.reason,
      })

      if (result.noop) {
        // A held event (see `EVENTS_HELD_BY_PROVIDER_OFFBOARD`) must not clear
        // the error that explains why the connection is held.
        const { lastError: _heldLastError, ...valuesWithoutLastError } =
          input.values ?? {}
        const values = {
          ...connectEventValues(existing),
          ...(result.heldByProviderOffboard
            ? valuesWithoutLastError
            : input.values),
          ...(result.reason ? { statusReason: result.reason } : {}),
        }
        const updated =
          Object.keys(values).length === 0
            ? existing
            : await connectionRepository.update(
                {
                  id: existing.id,
                  workspaceId: existing.workspaceId,
                  values,
                },
                client,
              )
        if (!updated) {
          throw new ConnectionNotFoundException(input.connectionId)
        }
        // Even a no-op FSM event must re-assert the Inbox mirror: a row
        // whose Inbox drifted from Connection (a write that bypassed the
        // engine, or a bug fixed after the fact) self-heals the next time
        // anything transitions it, instead of staying silently wrong.
        if (existing.inboxId) {
          await this.mirrorInboxStatus({
            inboxId: existing.inboxId,
            workspaceId: existing.workspaceId,
            to: result.to,
            reason: result.reason,
            tx: client,
          })
        }
        return { updated, pendingRelease: null }
      }

      const consumesQuota =
        result.quotaEdge === "consume" && existing.kind === "channel"
      const releasesQuota =
        result.quotaEdge === "release" && existing.kind === "channel"
      if (consumesQuota && !input.ownerId) {
        throw new Error(
          `connection ${existing.id} transition "${input.event}" would consume channel quota but no ownerId was supplied`,
        )
      }
      if (consumesQuota && input.tx && !input.quotaConsumption) {
        throw new Error(
          `connection ${existing.id} consumes channel quota inside a caller-owned transaction without rollback tracking`,
        )
      }

      if (consumesQuota && input.ownerId) {
        const consumed = await quotaEnforcementService.tryConsume({
          userId: input.ownerId,
          metric: "channels",
        })
        if (!consumed.ok) {
          throw limitReachedFor(
            consumed.level,
            "channels",
            channelLimitReachedException,
          )
        }
        Object.assign(quotaConsumption, {
          consumed: true,
          workspaceId: existing.workspaceId,
          workspaceUsageIncremented: false,
        })
      }

      const updated = await connectionRepository.update(
        {
          id: existing.id,
          workspaceId: existing.workspaceId,
          values: {
            ...connectEventValues(existing),
            ...input.values,
            status: result.to,
            statusReason: result.reason,
            connectedAt:
              result.quotaEdge === "consume"
                ? new Date()
                : existing.connectedAt,
            disconnectedAt:
              result.to === "disconnected"
                ? (existing.disconnectedAt ?? new Date())
                : null,
          },
        },
        client,
      )
      if (!updated) {
        throw new ConnectionNotFoundException(input.connectionId)
      }
      if (
        isActiveConnectionStatus(result.to) !==
        isActiveConnectionStatus(existing.status)
      ) {
        usabilityChange = {
          workspaceId: existing.workspaceId,
          provider: existing.provider,
        }
      }

      if (existing.inboxId) {
        await this.mirrorInboxStatus({
          inboxId: existing.inboxId,
          workspaceId: existing.workspaceId,
          to: result.to,
          reason: result.reason,
          tx: client,
        })
        // An inactive to active edge (a disconnected or
        // needs-reauth page connected again; connected and degraded flaps are
        // both active and never reset): its post sync, parked as not
        // connected or failed, is due again. Same tx as the status write.
        // Not on the no-op branch above, so a mere re-assertion never
        // retries a permanently failed sync.
        if (
          isActiveConnectionStatus(result.to) &&
          !isActiveConnectionStatus(existing.status)
        ) {
          // New credentials (a connect) fully reset; a resume brings none, so
          // only a row parked as not connected is released.
          const reactivate =
            input.event === "connect.completed"
              ? resetChannelPostSyncAfterAuthChange
              : releaseParkedChannelPostSync
          await reactivate(
            { inboxId: existing.inboxId, workspaceId: existing.workspaceId },
            client,
          )
        }
      }
      if (input.event === "user.disconnect") {
        await this.logUserChannelDisconnect(existing, client)
      }

      let pendingRelease: RunResult["pendingRelease"] = null
      if (consumesQuota && input.ownerId) {
        // Same transaction as the status write: when the workspace itself was
        // created earlier in this still-open `tx`, a write on another
        // connection cannot see it and trips the WorkspaceUsage FK.
        // `true` only when Redis took the +1; the rollback path then knows
        // whether there is a live increment left to undo (the durable row
        // goes with the transaction either way).
        quotaConsumption.workspaceUsageIncremented =
          await workspaceUsageService.increment(
            existing.workspaceId,
            "channels",
            1,
            client,
          )
      } else if (releasesQuota) {
        if (input.ownerId) {
          // Deferred: releasing here, inside the transaction, would race a
          // COMMIT failure (or, for a caller-owned `tx`, any later statement
          // in that same transaction) rolling back this very status write
          // after the release had already fired — under-counting quota on
          // rollback. The caller below only runs this once `run` has
          // returned from an actually-committed transaction.
          pendingRelease = {
            ownerId: input.ownerId,
            workspaceId: existing.workspaceId,
          }
        } else {
          logger.warn(
            {
              connectionId: existing.id,
              event: input.event,
              workspaceId: existing.workspaceId,
            },
            "connection transition: skipped channel quota release without owner",
          )
        }
      }

      return { updated, pendingRelease }
    }

    try {
      const { updated, pendingRelease } = input.tx
        ? await run(input.tx)
        : await db.transaction(run)
      if (input.tx && input.pendingRelease) {
        // Caller-owned transaction with a deferred-release handshake: only
        // the caller knows when its own transaction actually commits, so it
        // alone decides when to release — see `releasePendingQuota`.
        input.pendingRelease.current = pendingRelease
      } else if (pendingRelease) {
        // Either the self-managed path (`db.transaction(run)` has only just
        // resolved here because Postgres committed — safe to release now),
        // or a caller-owned `tx` that didn't opt into the handshake above —
        // same immediate-release behavior.
        await this.releaseQuotaEdge(
          pendingRelease.ownerId,
          pendingRelease.workspaceId,
        )
      }
      if (usabilityChange && !input.tx) {
        // Committed: the ad accounts this connection reads (Google Ads) get their health
        // checked at the next scan, so `reconnect` opens or resolves with no sync running.
        // Inside a caller's transaction the commit is not known here; those are connects,
        // which also ask for a rediscovery that marks the accounts.
        await markConnectionAccountsDue(usabilityChange)
      }
      return updated
    } catch (err) {
      if (quotaConsumption.consumed && input.ownerId) {
        await this.releaseQuotaEdge(
          input.ownerId,
          quotaConsumption.workspaceId,
          quotaConsumption.workspaceUsageIncremented ? "rollback" : "skip",
        )
        Object.assign(quotaConsumption, {
          consumed: false,
          workspaceId: undefined,
          workspaceUsageIncremented: false,
        })
      }
      throw err
    }
  }

  /**
   * Whether a send for this inbox should go out now. One indexed read; an
   * unknown inbox or a row with no `Connection` sends as before.
   */
  async resolveSendDecision(input: {
    inboxId: string
  }): Promise<ConnectionSendDecision> {
    const connection = await connectionRepository.findByInboxId(input)
    return resolveConnectionSendDecision(connection ?? null)
  }

  /**
   * Applies a provider-reported account lifecycle event (revoked / offboarded /
   * reconnected) to one connection. The ordering check and the transition share
   * one transaction and one row lock, so concurrent or redelivered webhooks
   * resolve to a single winner. A revoke's quota release fires after the commit.
   * `callerTransaction` joins a transaction the caller owns (to make the change
   * atomic with its own writes): the caller then releases the pending quota
   * once its transaction has committed.
   */
  async applyProviderAccountEvent(input: {
    connectionId: string
    event: ProviderAccountEventKind
    occurredAt: Date
    /** The quota owner released on a revoke. */
    ownerId: string
    lastError?: string
    callerTransaction?: {
      tx: DatabaseClient
      pendingRelease: PendingQuotaReleaseRef
    }
  }): Promise<{ outcome: ProviderEventOrder; connection: ConnectionModel }> {
    const strategy = PROVIDER_ACCOUNT_EVENT_STRATEGY[input.event]
    const pendingRelease =
      input.callerTransaction?.pendingRelease ?? createPendingRelease()

    const run = async (tx: DatabaseClient) => {
      const existing = await connectionRepository.findByIdForUpdateById(
        { id: input.connectionId },
        tx,
      )
      if (!existing) {
        throw new ConnectionNotFoundException(input.connectionId)
      }

      const outcome = decideProviderEventOrder(
        { at: existing.providerEventAt, kind: existing.providerEventKind },
        { at: input.occurredAt, kind: input.event },
      )
      if (outcome !== "apply") {
        return { outcome, connection: existing }
      }

      // A reconnect resolves the error an offboard left behind, but a late one
      // must not erase an unrelated error (e.g. a failing token refresh).
      const lastError =
        input.lastError ??
        (strategy.clearsLastError && isProviderOffboardedConnection(existing)
          ? null
          : undefined)

      const connection = await this.transition({
        connectionId: input.connectionId,
        event: strategy.connectionEvent,
        reason: strategy.reason,
        ownerId: input.ownerId,
        tx,
        pendingRelease,
        values: {
          providerEventAt: input.occurredAt,
          providerEventKind: input.event,
          ...(lastError === undefined ? {} : { lastError }),
        },
      })
      return { outcome, connection }
    }

    if (input.callerTransaction) {
      return await run(input.callerTransaction.tx)
    }
    const result = await db.transaction(run)
    await this.releasePendingQuota(pendingRelease.current)
    return result
  }

  /**
   * Convenience wrapper over `transition` for the common "provider says the
   * token/account is no longer usable" path (`AuthStore.markOffline`,
   * webhook-driven revocation) — always fires `auth.revoked`.
   */
  async markUnhealthy(input: {
    connectionId: string
    reason?: ConnectionStatusReason
    ownerId?: string
    tx?: DatabaseClient
  }): Promise<ConnectionModel> {
    return await this.transition({
      connectionId: input.connectionId,
      event: "auth.revoked",
      reason: input.reason ?? "token_revoked",
      ownerId: input.ownerId,
      tx: input.tx,
    })
  }

  /** Releases a quota reservation after its caller-owned transaction rolls back. */
  async compensateQuotaConsumption(input: {
    ownerId: string
    workspaceId: string
    workspaceUsageIncremented: boolean
  }): Promise<void> {
    await this.releaseQuotaEdge(
      input.ownerId,
      input.workspaceId,
      input.workspaceUsageIncremented ? "rollback" : "skip",
    )
  }

  /**
   * Releases a `channels` quota unit a `transition` call deferred via its
   * `pendingRelease` handshake — call only after the caller-owned
   * transaction that ran `transition` has actually committed (a later
   * rollback must never release). No-ops when nothing was deferred (the
   * transition didn't cross an active→inactive edge, or `pendingRelease`
   * wasn't supplied to it in the first place).
   */
  async releasePendingQuota(
    pendingRelease: PendingQuotaRelease | null,
  ): Promise<void> {
    if (!pendingRelease) {
      return
    }
    await this.releaseQuotaEdge(
      pendingRelease.ownerId,
      pendingRelease.workspaceId,
    )
  }

  /**
   * Shared `(provider, sourceId)` lookup behind `markUnhealthyByIdentifier`
   * and `markDegradedByIdentifier` — see the former's doc for the
   * `workspaceId`-present-vs-absent resolution difference and the
   * ambiguity warning on an any-workspace fallback.
   */
  private async findConnectionByIdentifier(input: {
    provider: IntegrationType
    identifier: string
    workspaceId?: string
  }): Promise<ConnectionModel | null> {
    const existing = input.workspaceId
      ? await connectionRepository.findByProviderSourceId({
          workspaceId: input.workspaceId,
          provider: input.provider,
          sourceId: input.identifier,
        })
      : await connectionRepository.findByProviderAndSourceIdAnyWorkspace({
          provider: input.provider,
          sourceId: input.identifier,
        })
    if (!existing) {
      return null
    }
    if (!(input.workspaceId || isActiveConnectionStatus(existing.status))) {
      // No ACTIVE row matched `(provider, identifier)` — the repository
      // fell back to its "any row, most recent" branch, which can be a
      // stale disconnected row (possibly from a DIFFERENT workspace that
      // reconnected the same external account elsewhere). Proceeding is still
      // the best available option because webhooks carry no workspace id, so
      // the warning makes the ambiguity observable.
      logger.warn(
        {
          provider: input.provider,
          identifier: input.identifier,
          connectionId: existing.id,
          status: existing.status,
        },
        "findConnectionByIdentifier: no ACTIVE connection matched; falling back to the most recent non-active row",
      )
    }
    return existing
  }

  /**
   * Same as `markUnhealthy`, resolved by `(provider, sourceId)` instead of a
   * known `Connection.id` — the shape a provider webhook payload (TikTok
   * `authorization.removed`'s `openId`, etc.) actually carries. Silently
   * no-ops when no matching connection exists (an orphaned/duplicate webhook
   * delivery, not a caller error).
   *
   * Pass `workspaceId` whenever the caller already knows it (e.g. TikTok's
   * `authorization.removed`, which carries the integration row's
   * `workspaceId`) — this resolves the exact `(workspaceId, provider,
   * sourceId)` unique row instead of the any-workspace fallback below, so a
   * different workspace's reconnected copy of the same external account can
   * never be marked unhealthy by mistake.
   */
  async markUnhealthyByIdentifier(input: {
    provider: IntegrationType
    identifier: string
    reason?: ConnectionStatusReason
    ownerId?: string
    workspaceId?: string
    /**
     * The channel's inbox, when the caller has the legacy satellite row. A
     * channel with no `Connection` row (an orphan) then still has its
     * `Inbox.status` set to `needs_reauth` instead of staying `connected`.
     */
    inboxId?: string
  }): Promise<ConnectionModel | null> {
    const existing = await this.findConnectionByIdentifier(input)
    if (!existing) {
      if (input.inboxId && input.workspaceId) {
        await this.markLegacyInboxUnhealthy({
          inboxId: input.inboxId,
          workspaceId: input.workspaceId,
          reason: input.reason,
        })
      }
      return null
    }
    // Refresh crons and token-revoked handlers carry no owner. Without one,
    // `transition` cannot release the `channels` unit, so a later reconnect
    // consumes a second one and can hit the plan limit. Resolve it from the
    // connection's own workspace, as `reconnectInbox` does.
    const ownerId =
      input.ownerId ??
      (await workspaceMemberService.findOwnerUserIdByWorkspaceId({
        workspaceId: existing.workspaceId,
      }))
    return await this.markUnhealthy({
      connectionId: existing.id,
      reason: input.reason,
      ownerId,
    })
  }

  /**
   * The transient counterpart of `markUnhealthyByIdentifier`: a token
   * refresh attempt failed without the provider confirming the token/
   * account itself was revoked (an API outage, rate limit, etc.) —
   * `refresh.transient_failure` moves an active connection to `degraded`
   * (reason defaults to `refresh_failed`) instead of `needs_reauth`,
   * leaving `channels` quota untouched (the quota edge only fires on an
   * active/inactive boundary crossing, and `degraded` is still active — see
   * `isActiveConnectionStatus`). A non-active connection is left alone (a
   * no-op, not an error): a refresh failure on an already-disconnected row
   * has nothing to degrade.
   */
  async markDegradedByIdentifier(input: {
    provider: IntegrationType
    identifier: string
    reason?: ConnectionStatusReason
    workspaceId?: string
  }): Promise<ConnectionModel | null> {
    const existing = await this.findConnectionByIdentifier(input)
    if (!(existing && isActiveConnectionStatus(existing.status))) {
      return null
    }
    return await this.transition({
      connectionId: existing.id,
      event: "refresh.transient_failure",
      reason: input.reason ?? "refresh_failed",
    })
  }

  /**
   * `markUnhealthyByIdentifier`'s counterpart for a provider whose `Inbox`
   * row predates its `Connection` backfill — no `Connection` row exists yet
   * to resolve `(provider, identifier)` against, so the caller (a webhook
   * handler that already has the legacy per-provider row, e.g.
   * `IntegrationTiktok`) passes `inboxId` directly. Mirrors `Inbox.status`
   * to `needs_reauth` the same way `transition`'s `auth.revoked` edge does
   * for a backfilled connection — deliberately NOT `inboxService.disconnect`,
   * which also releases `channels` quota: an un-backfilled row's channel
   * was never consumed through this Connection-domain `tryConsume`/
   * `release` pairing in the first place (it predates the engine), so this
   * function has no tracked unit to pair a release against here. The
   * resulting drift — the owner stays charged for a channel stuck in
   * `needs_reauth` — is corrected once the row is backfilled and
   * reconciled, not by a point release in this fallback.
   */
  async markLegacyInboxUnhealthy(input: {
    inboxId: string
    workspaceId: string
    reason?: ConnectionStatusReason
    /** Joins a caller-owned transaction (e.g. to stop a coexist run atomically). */
    tx?: DatabaseClient
  }): Promise<void> {
    const mirror = (tx: DatabaseClient) =>
      this.mirrorInboxStatus({
        inboxId: input.inboxId,
        workspaceId: input.workspaceId,
        to: "needs_reauth",
        reason: input.reason ?? "token_revoked",
        tx,
      })
    if (input.tx) {
      await mirror(input.tx)
      return
    }
    await db.transaction(mirror)
  }

  /** Thin pass-through for a workspace-scoped `(provider, sourceId)` lookup — the unique-key read a caller needs before a write it drives (e.g. the legacy AI-provider disconnect alias), so app-layer code never imports `connectionRepository` directly. */
  async findByProviderSourceId(input: {
    workspaceId: string
    provider: IntegrationType
    sourceId: string
  }): Promise<ConnectionModel | undefined> {
    return await connectionRepository.findByProviderSourceId(input)
  }

  /** Every distinct provider with a non-disconnected `Connection` row in this workspace — backs the connect catalog's "already connected" check with one `SELECT DISTINCT` instead of paging through every matching row. */
  async listProvidersWithStatus(input: {
    workspaceId: string
    statuses: ConnectionStatus[]
  }): Promise<IntegrationType[]> {
    return await connectionRepository.distinctProvidersByStatus(input)
  }

  /** Records a successful `AuthStore.save` after the auth write commits. */
  async recordAuthSaved(input: {
    connectionId: string
    authExpiresAt?: Date | null
    tx?: DatabaseClient
  }): Promise<ConnectionModel> {
    return await this.transition({
      connectionId: input.connectionId,
      event: "auth.saved",
      values: {
        authExpiresAt: input.authExpiresAt ?? null,
        lastError: null,
      },
      tx: input.tx,
    })
  }

  private async mirrorInboxStatus(input: {
    inboxId: string
    workspaceId: string
    to: ConnectionStatus
    reason: ConnectionStatusReason | null
    tx: DatabaseClient
  }): Promise<void> {
    const isActive = isActiveConnectionStatus(input.to)
    await inboxRepository.updateConnectionMirror(
      {
        inboxId: input.inboxId,
        workspaceId: input.workspaceId,
        values: isActive
          ? {
              status: "connected",
              disconnectedAt: null,
              disconnectReason: null,
            }
          : {
              status: "disconnected",
              // A no-op re-assertion (`reason === null`) must preserve
              // whatever `disconnectedAt`/`disconnectReason` is already
              // stored — only a real transition stamps fresh values.
              ...(input.reason
                ? {
                    disconnectedAt: new Date(),
                    disconnectReason:
                      CONNECTION_TO_INBOX_DISCONNECT_REASON[input.reason],
                  }
                : {}),
            },
      },
      input.tx,
    )
    if (!isActive) {
      const ref = { workspaceId: input.workspaceId, inboxId: input.inboxId }
      if (await aiHandoverSettingsRepository.lockExisting(ref, input.tx)) {
        await aiHandoverBulkRunRepository.cancelLive(ref, input.tx)
      }
    }
  }

  /**
   * Best-effort release of one unit of the owner's `channels` enforcement
   * quota, then a best-effort mirror onto the workspace's display-only
   * `channels` usage counter. Consume is handled inline in `transition`
   * (it must run BEFORE the status write and throw on failure, unlike
   * release, which never blocks/rolls back an already-inactive connection).
   * This is the release-only counterpart and the only Connection-domain
   * channel path that moves either counter.
   */
  private async releaseQuotaEdge(
    ownerId: string,
    workspaceId: string,
    workspaceUsage: WorkspaceUsageRelease = "decrement",
  ): Promise<void> {
    // Best-effort: never block/roll back the status transition if release
    // fails — the nightly reconcile self-heals. A real Redis/DB error here
    // must not undo the status write this runs alongside in the same
    // transaction, matching `inboxService.disconnect`'s existing release
    // call.
    await quotaEnforcementService
      .release({ userId: ownerId, metric: "channels" })
      .catch((err) => {
        logger.warn(
          { err, workspaceId, ownerId },
          "connection disconnect: channel quota release failed",
        )
      })
    if (workspaceUsage === "skip") {
      return
    }
    if (workspaceUsage === "rollback") {
      // The usage row was written on the transaction that just rolled back, so
      // only the live counter is out of step.
      await workspaceUsageService
        .rollbackLiveIncrement(workspaceId, "channels")
        .catch((err) => {
          logger.warn(
            { err, workspaceId, ownerId },
            "connection rollback: workspace usage live counter rollback failed",
          )
        })
      return
    }
    await workspaceUsageService
      .decrement(workspaceId, "channels")
      .catch((err) => {
        logger.warn(
          { err, workspaceId, ownerId },
          "connection disconnect: workspace usage channel decrement failed",
        )
      })
  }
}

export const connectionStateService = new ConnectionStateService()
