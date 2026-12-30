import { db, eq, sql } from "@chatbotx.io/database/client"
import { connectionRepository } from "@chatbotx.io/database/repositories"
import { inboxModel } from "@chatbotx.io/database/schema"
import { distributedLock } from "@chatbotx.io/redis"
import { type AuthStore, type AuthValue, SdkException } from "@chatbotx.io/sdk"
import { authExpiresAtOf } from "../connection/auth-expiry"
import { InvalidConnectionTransitionException } from "../connection/state"
import { connectionStateService } from "../connection/state-service"
import type { WorkspaceAuthCodec } from "../connection/store-bindings"
import { logger } from "../logger"
import { workspaceMemberService } from "../workspace-member/service"
import { makeEncryptedAuthStore } from "./encrypted-auth-store"

const REFRESH_LOCK_TIMEOUT_SECONDS = 10

const channelToIntegrationTable = (channel: string): string => {
  const integrationName = channel
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("")
  return `Integration${integrationName}`
}

/**
 * `id` is required to load and save the satellite row; `inboxId` identifies
 * inbox-bound integrations when resolving their mirrored `Connection` row.
 */
export type AuthStoreIntegrationRow = {
  id: string
  inboxId?: string | null
  integrationId?: string | null
}

/**
 * Build an {@link AuthStore} bound to an EXPLICIT table name — the shared
 * implementation behind {@link makeAuthStore}. Exposed directly for auth
 * tables that don't follow the `Integration<Channel>` naming convention
 * `makeAuthStore` derives (e.g. `MessagingAdsConnection`, which is keyed to a
 * channel integration but is not itself an `Integration<Channel>` row) —
 * see `buildMessagingAdsContext` in
 * `@chatbotx.io/business/messaging-ads-connection`: passing a
 * `MessagingAdsConnection` row through `makeAuthStore` would read/write the
 * WRONG table (`channelToIntegrationTable` would derive
 * `IntegrationMessagingAdsConnection`, which does not exist).
 *
 * With `codec` (a workspace-integration table whose store binding encrypts the
 * auth column) the store is {@link makeEncryptedAuthStore}'s instead, under the
 * same lock. Without it the column is read and written as is.
 */
export const makeAuthStoreForTable = <TAuth extends AuthValue = AuthValue>(
  tableName: string,
  lockKeyPrefix: string,
  integration: AuthStoreIntegrationRow,
  codec?: WorkspaceAuthCodec,
): AuthStore<TAuth> => {
  const fallbackLockKey = `auth:refresh:${lockKeyPrefix}:${integration.id}`
  /**
   * Resolves the `Connection` row mirroring this `Integration<Channel>` (or
   * workspace-integration satellite) row so state changes route through
   * `connectionStateService` instead of writing `Inbox` directly. Returns
   * `undefined` for a row not yet covered by `Connection` — either it
   * predates the `packages/database/scripts/backfill-connections.ts` one-time
   * run and hasn't been backfilled yet, or it's a provider the
   * backfill/engine deliberately skips (e.g. `metaCatalog`/`outlookCalendar`,
   * which have no `Connection` adapter at all — see `CONNECTION_REGISTRY`).
   * Once backfill has run and `--verify` reports zero gaps on this
   * environment, this `undefined` branch — and the matching "pre-backfill
   * fallback" branches below and in `ConnectionStateService.disconnectInbox`
   * (`../connection/state-service.ts`) — become dead code safe to delete.
   */
  const resolveConnection = async () => {
    if (integration.inboxId) {
      return await connectionRepository.findByInboxId({
        inboxId: integration.inboxId,
      })
    }
    if (integration.integrationId) {
      return await connectionRepository.findByIntegrationId({
        integrationId: integration.integrationId,
      })
    }
    return
  }

  // With a codec the Connection is looked up once, for the lock key, and reused:
  // once a single-use refresh token is spent, saving must not depend on another
  // read.
  let lockedConnection: ReturnType<typeof resolveConnection> | undefined
  const connectionOf = codec
    ? () => {
        lockedConnection ??= resolveConnection()
        return lockedConnection
      }
    : resolveConnection

  const withLock = async <T>(fn: () => Promise<T>): Promise<T> => {
    const connection = await connectionOf()
    return await distributedLock.runExclusive({
      key: connection
        ? `auth:refresh:connection:${connection.id}`
        : fallbackLockKey,
      timeoutInSeconds: REFRESH_LOCK_TIMEOUT_SECONDS,
      fn,
    })
  }

  if (codec) {
    return makeEncryptedAuthStore<TAuth>({
      tableName,
      lockKeyPrefix,
      rowId: integration.id,
      codec,
      resolveConnection: connectionOf,
      withLock,
    })
  }

  return {
    load: async () => {
      const result = await db.execute<{ auth: TAuth }>(
        sql`SELECT auth FROM ${sql.identifier(tableName)} WHERE "id" = ${integration.id} LIMIT 1`,
      )
      if (!result.rows[0]) {
        throw new SdkException(
          `Unable to load auth for ${lockKeyPrefix} integration ${integration.id}`,
        )
      }
      return result.rows[0].auth
    },
    save: async (auth: TAuth) => {
      const result = await db.execute<Record<string, unknown>>(
        sql`UPDATE ${sql.identifier(tableName)} SET auth = ${JSON.stringify(auth)}::jsonb WHERE "id" = ${integration.id}`,
      )
      if (result.rowCount === 0) {
        throw new SdkException(
          `Unable to save auth for ${lockKeyPrefix} integration ${integration.id}`,
        )
      }
      const connection = await resolveConnection()
      if (!connection) {
        // Pre-backfill fallback: no `Connection` row to mirror onto yet.
        return
      }
      const authExpiresAt = authExpiresAtOf(auth)
      // `auth.saved` only transitions a currently-ACTIVE (connected/
      // degraded) connection — it throws from `needs_reauth`/`paused`/
      // `disconnected` (see `transitionConnection`). The row write above
      // already succeeded and is the source of truth for the refreshed
      // token; a token refresh that happens to still work while the
      // `Connection` is in one of those inactive states (a stale
      // revocation, a pause mid-refresh, a disconnect race) must not fail
      // the whole refresh/send over a state-machine mirror that was never
      // going to apply anyway.
      try {
        await connectionStateService.recordAuthSaved({
          connectionId: connection.id,
          authExpiresAt,
        })
      } catch (err) {
        if (err instanceof InvalidConnectionTransitionException) {
          logger.warn(
            { err, connectionId: connection.id },
            "auth-store: recordAuthSaved could not transition an inactive connection; auth was still saved",
          )
          return
        }
        throw err
      }
    },
    withLock,
    markOffline: async () => {
      const connection = await resolveConnection()
      if (connection) {
        const ownerId =
          await workspaceMemberService.findOwnerUserIdByWorkspaceId({
            workspaceId: connection.workspaceId,
          })
        await connectionStateService.markUnhealthy({
          connectionId: connection.id,
          ownerId,
        })
        return
      }
      // Pre-backfill fallback: no `Connection` row exists yet for this
      // integration — preserve the legacy Inbox disconnect.
      if (!integration.inboxId) {
        return
      }
      await db
        .update(inboxModel)
        .set({ status: "disconnected" })
        .where(eq(inboxModel.id, integration.inboxId))
    },
  }
}

/**
 * Build an {@link AuthStore} bound to a specific `Integration<Channel>` row.
 * The store reads/writes the row's `auth` column, serializes concurrent
 * refreshes via the shared distributed lock, and routes terminal refresh
 * failures through `connectionStateService.markUnhealthy` when a mirrored
 * `Connection` row exists.
 */
export const makeAuthStore = <TAuth extends AuthValue = AuthValue>(
  channel: string,
  integration: AuthStoreIntegrationRow,
): AuthStore<TAuth> => {
  // This store has no codec, so it would hand back ciphertext typed as auth.
  if (channel === "leadConnector") {
    throw new SdkException(
      "LeadConnector auth is stored encrypted: use integrationLeadConnectorService.getFreshAuth",
    )
  }
  const integrationTable = channelToIntegrationTable(channel)
  return makeAuthStoreForTable<TAuth>(integrationTable, channel, integration)
}
