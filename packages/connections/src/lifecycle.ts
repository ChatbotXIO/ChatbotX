import {
  authExpiresAtOf,
  connectionStateService,
  createPendingRelease,
  InvalidConnectionTransitionException,
  isActiveConnectionStatus,
  resolveForeignKey,
  resolveOwnerId,
} from "@chatbotx.io/business/connection"
import {
  connectionInactiveException,
  connectionManualTokenUpdateRequiredException,
  connectionNotConfiguredException,
  connectionNotRefreshableException,
  notFoundException,
  toPublicErrorMessage,
} from "@chatbotx.io/business/errors"
import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import { connectionRepository } from "@chatbotx.io/database/repositories"
import type { ConnectionModel } from "@chatbotx.io/database/types"
import { distributedLock } from "@chatbotx.io/redis"
import type { AuthStore, AuthValue } from "@chatbotx.io/sdk"

import { findOrThrow, guardAuthWrite, resolveAdapter } from "./internal"
import { logger } from "./logger"

const REFRESH_LOCK_TIMEOUT_SECONDS = 10
/** The margin the SDK's own refresh uses (`ensureFreshAuth`). */
const REFRESH_MARGIN_MS = 5 * 60 * 1000

/**
 * Whether two reads of a satellite row's auth are the same credential. The
 * client secret is left out only for a store that resolves it on load (see
 * `ConnectionStoreBinding.resolvesClientSecret`).
 */
const isSameAuth = (
  a: AuthValue,
  b: AuthValue,
  store: { resolvesClientSecret?: boolean },
): boolean => {
  const comparable = (auth: AuthValue) =>
    JSON.stringify(
      store.resolvesClientSecret ? { ...auth, clientSecret: undefined } : auth,
    )
  return comparable(a) === comparable(b)
}

const loadActiveConnectionStore = async (input: {
  connectionId: string
  workspaceId: string
}) => {
  const connection = await findOrThrow(input)
  if (!isActiveConnectionStatus(connection.status)) {
    throw connectionInactiveException()
  }
  const adapter = resolveAdapter(connection.provider)
  if (!adapter.store) {
    throw connectionNotConfiguredException(connection.provider)
  }
  const foreignKey = resolveForeignKey(connection)
  if (!foreignKey) {
    throw connectionNotConfiguredException(connection.provider)
  }
  return { connection, adapter, foreignKey, store: adapter.store }
}

type ActiveConnectionStore = Awaited<
  ReturnType<typeof loadActiveConnectionStore>
>

/**
 * Locks the Connection row, then the satellite row (the order every writer
 * uses), and returns the stored auth.
 */
const lockStoredAuth = async (
  { connection, foreignKey, store }: ActiveConnectionStore,
  tx: DatabaseClient,
): Promise<AuthValue> => {
  await connectionRepository.findByIdForUpdateById({ id: connection.id }, tx)
  return await store.loadAuthByForeignKey(
    foreignKey,
    connection.workspaceId,
    tx,
    { lockForUpdate: true },
  )
}

/**
 * Records a revoked auth while `isUnchanged` still holds in the same
 * transaction, so a result that lands after a reconnect never flips the new
 * auth's connection. `undefined` when the auth had changed.
 */
const markRevokedIfUnchanged = async (input: {
  connection: ConnectionModel
  ownerId: string | undefined
  isUnchanged: (tx: DatabaseClient) => Promise<boolean>
}): Promise<ConnectionModel | undefined> => {
  const pendingRelease = createPendingRelease()
  const updated = await db.transaction(async (tx) => {
    if (!(await input.isUnchanged(tx))) {
      return
    }
    return await connectionStateService.transition({
      connectionId: input.connection.id,
      event: "auth.revoked",
      reason: "token_revoked",
      ownerId: input.ownerId,
      tx,
      pendingRelease,
    })
  })
  if (updated) {
    await connectionStateService.releasePendingQuota(pendingRelease.current)
  }
  return updated
}

/**
 * User-initiated teardown: local state ALWAYS finalizes (FSM transition +
 * satellite row delete) regardless of provider-side disconnect/webhook-
 * unsubscribe outcome — a flaky/down third-party API must never trap a
 * workspace into being unable to remove a channel it no longer wants. Every
 * provider-side failure is recorded on `Connection.lastError` for
 * observability instead. A provider whose row is deleted here can have it
 * returned as well (`ConnectionAdapter.returnsTeardownErrors`).
 *
 * This generic path does not port bespoke provider teardown side effects;
 * existing per-channel disconnect actions retain those responsibilities.
 */
export const disconnect = async (input: {
  connectionId: string
  workspaceId: string
}): Promise<ConnectionModel> => {
  const connection = await findOrThrow(input)
  const adapter = resolveAdapter(connection.provider)
  const foreignKey = resolveForeignKey(connection)
  const teardownErrors: string[] = []
  let withinTransactionTeardown:
    | ((tx: DatabaseClient) => Promise<void>)
    | null = null
  let afterCommitTeardown: (() => Promise<void>) | undefined

  if (adapter.store && foreignKey) {
    let auth: AuthValue | null = null
    try {
      auth = await adapter.store.loadAuthByForeignKey(
        foreignKey,
        connection.workspaceId,
      )
    } catch (err) {
      teardownErrors.push(
        toPublicErrorMessage(err, "Provider-side teardown failed"),
      )
      logger.error(
        { err, connectionId: connection.id, provider: connection.provider },
        "connection disconnect: failed to load auth for provider-side teardown",
      )
    }
    if (auth) {
      let skipGenericRemoteTeardown = false
      if (adapter.teardown) {
        try {
          const result = await adapter.teardown({ connection, auth })
          withinTransactionTeardown = result.withinTransaction
          afterCommitTeardown = result.afterCommit
          skipGenericRemoteTeardown = result.skipGenericRemoteTeardown
          teardownErrors.push(...(result.remoteErrors ?? []))
        } catch (err) {
          teardownErrors.push(
            toPublicErrorMessage(err, "Provider-side teardown failed"),
          )
          logger.error(
            { err, connectionId: connection.id, provider: connection.provider },
            "connection disconnect: provider-specific teardown failed",
          )
        }
      }
      if (!skipGenericRemoteTeardown) {
        if (adapter.integration) {
          try {
            await adapter.integration.disconnect(auth)
          } catch (err) {
            teardownErrors.push(
              toPublicErrorMessage(err, "Provider-side teardown failed"),
            )
            logger.error(
              {
                err,
                connectionId: connection.id,
                provider: connection.provider,
              },
              "connection disconnect: provider-side disconnect failed",
            )
          }
        }
        if (adapter.provider.webhook) {
          try {
            await adapter.provider.webhook.unsubscribe({ auth })
          } catch (err) {
            teardownErrors.push(
              toPublicErrorMessage(err, "Webhook unsubscribe failed"),
            )
            logger.error(
              {
                err,
                connectionId: connection.id,
                provider: connection.provider,
              },
              "connection disconnect: webhook unsubscribe failed",
            )
          }
        }
      }
    } else {
      const authUnavailableError = new Error(
        "Provider authentication was unavailable for teardown",
      )
      teardownErrors.push(authUnavailableError.message)
      logger.error(
        {
          err: authUnavailableError,
          connectionId: connection.id,
          provider: connection.provider,
        },
        "connection disconnect: provider-side teardown skipped because auth is unavailable",
      )
    }
  }

  const ownerId = await resolveOwnerId(connection)
  // `transition`'s "user.disconnect" edge may decide to release one unit of
  // `channels` quota — deferred here (instead of released inline by
  // `transition`) because this function's own `db.transaction` below does
  // more work (teardown, satellite-row delete) after the transition call;
  // releasing before that transaction actually commits would under-count
  // the release if a later statement in it rolled the whole thing back.
  const pendingRelease = createPendingRelease()
  try {
    const updated = await db.transaction(async (tx) => {
      const result = await connectionStateService.transition({
        connectionId: connection.id,
        event: "user.disconnect",
        ownerId,
        tx,
        pendingRelease,
      })
      if (withinTransactionTeardown) {
        await withinTransactionTeardown(tx)
      }
      if (teardownErrors.length > 0) {
        await connectionRepository.update(
          {
            id: connection.id,
            workspaceId: connection.workspaceId,
            values: { lastError: teardownErrors.join("; ") },
          },
          tx,
        )
      }
      if (adapter.store && foreignKey) {
        await adapter.store.deleteRowByForeignKey(
          foreignKey,
          connection.workspaceId,
          tx,
        )
      }
      return result
    })
    // The transaction above just committed — safe to release now.
    await connectionStateService.releasePendingQuota(pendingRelease.current)
    await afterCommitTeardown?.().catch((err) => {
      logger.error(
        { err, connectionId: connection.id, provider: connection.provider },
        "connection disconnect: post-commit teardown failed",
      )
    })
    return adapter.returnsTeardownErrors
      ? { ...updated, lastError: teardownErrors.join("; ") || null }
      : updated
  } catch (err) {
    const lastError = [
      ...teardownErrors,
      toPublicErrorMessage(err, "Local disconnect finalization failed"),
    ].join("; ")
    await connectionRepository
      .update({
        id: connection.id,
        workspaceId: connection.workspaceId,
        values: { lastError },
      })
      .catch((persistErr) => {
        logger.error(
          {
            err: persistErr,
            connectionId: connection.id,
            provider: connection.provider,
          },
          "connection disconnect: failed to persist teardown error after transaction rollback",
        )
      })
    throw err
  }
}

/** Forces `refreshAuth` regardless of expiry — `POST /v1/connections/{id}/refresh`. */
export const refresh = async (input: {
  connectionId: string
  workspaceId: string
}): Promise<ConnectionModel> => {
  const active = await loadActiveConnectionStore(input)
  const { connection, adapter, foreignKey, store } = active
  if (!adapter.integration?.refreshAuth) {
    throw connectionNotRefreshableException(connection.provider)
  }

  const auth = await store.loadAuthByForeignKey(
    foreignKey,
    connection.workspaceId,
  )
  // A pasted token has nothing to exchange: say so instead of "refreshing" it.
  if (adapter.provider.isManualTokenAuth?.(auth)) {
    throw connectionManualTokenUpdateRequiredException()
  }
  // The auth this refresh attempt started from (the last one `load` read).
  let attemptedAuth: AuthValue = auth
  // Under both locks: whether the stored auth is still the one this attempt
  // started from and not a pasted token.
  const lockIfAuthUnchanged = async (tx: DatabaseClient): Promise<boolean> => {
    const stored = await lockStoredAuth(active, tx)
    return (
      !adapter.provider.isManualTokenAuth?.(stored) &&
      isSameAuth(stored, attemptedAuth, store)
    )
  }
  const authStore: AuthStore<AuthValue> = {
    load: async () => {
      attemptedAuth = await store.loadAuthByForeignKey(
        foreignKey,
        connection.workspaceId,
      )
      return attemptedAuth
    },
    save: async (newAuth) => {
      // One transaction, Connection first and then the satellite row (the
      // order every writer uses). Under both locks the refresh lands only if
      // the stored auth is still the one it started from, so a reconnect or a
      // pasted token written meanwhile is never overwritten, and the health
      // projection below can never restore a state a newer write changed.
      const outcome = await db.transaction(async (tx) => {
        const isUnchanged = await lockIfAuthUnchanged(tx)
        // A pasted token is replaced by hand, never "refreshed".
        if (adapter.provider.isManualTokenAuth?.(newAuth) || !isUnchanged) {
          return "skipped" as const
        }
        // The provider's write guard still has the last word.
        await guardAuthWrite({
          adapter,
          connection,
          workspaceId: connection.workspaceId,
          incoming: newAuth,
          tx,
        })
        const saved = await store.saveAuthByForeignKey(
          foreignKey,
          connection.workspaceId,
          newAuth,
          undefined,
          tx,
        )
        if (!saved) {
          throw new Error(
            `Connection ${connection.id} auth persistence did not match a satellite row`,
          )
        }
        try {
          await connectionStateService.recordAuthSaved({
            connectionId: connection.id,
            authExpiresAt: authExpiresAtOf(newAuth),
            tx,
          })
        } catch (err) {
          if (!(err instanceof InvalidConnectionTransitionException)) {
            throw err
          }
          logger.warn(
            { err, connectionId: connection.id },
            "connection refresh: auth was saved after an inactive transition",
          )
        }
        return "saved" as const
      })
      if (outcome === "skipped") {
        logger.info(
          { connectionId: connection.id },
          "connection refresh: result not saved, the stored auth changed or is a pasted token",
        )
      }
    },
    withLock: (fn) =>
      distributedLock.runExclusive({
        key: `auth:refresh:connection:${connection.id}`,
        timeoutInSeconds: REFRESH_LOCK_TIMEOUT_SECONDS,
        fn,
      }),
    markOffline: async () => {
      // A terminal failure of THIS attempt: it is recorded only while the
      // stored auth is still the one the attempt started from and is not a
      // pasted token, so a failure that lands after a reconnect or a
      // conversion never flips the new auth's connection.
      const updated = await markRevokedIfUnchanged({
        connection,
        ownerId: await resolveOwnerId(connection),
        isUnchanged: lockIfAuthUnchanged,
      })
      if (!updated) {
        logger.info(
          { connectionId: connection.id },
          "connection refresh: terminal failure ignored, the auth changed while the refresh ran",
        )
      }
    },
  }

  // `refreshAuth`/`ensureFreshAuth` only ever read `ctx.auth`/`ctx.authStore`
  // (never `ctx.platform`/`ctx.storagePrefix`/`ctx.integrationDetail`) —
  // see `Integration.refreshAndPersist` in `@chatbotx.io/sdk`. The
  // `platform` stub below is structurally required but never invoked on
  // this path.
  await adapter.integration.ensureFreshAuth(
    {
      storagePrefix: "",
      auth,
      authStore,
      platform: {
        appUrl: "",
        publicRealtimeUrl: "",
        storageUrl: "",
        publishGuestRealtimeEvent: async () => undefined,
      },
    },
    { force: true },
  )

  const refreshed = await connectionRepository.findById({ id: connection.id })
  if (!refreshed) {
    throw notFoundException("Connection not found")
  }
  return refreshed
}

const isAccessTokenExpiring = (auth: AuthValue, marginMs: number): boolean =>
  auth.authType === "oauth2" &&
  Boolean(auth.tokens.expiresAt) &&
  Date.parse(auth.tokens.expiresAt as string) - Date.now() < marginMs

/**
 * The stored auth to probe with, refreshed first when a `refreshBeforeVerify`
 * provider's access token is expiring. `undefined` when there is nothing to
 * probe: the grant is dead, or the token has expired and could not be refreshed
 * (probing with it would look like a revoked connection).
 */
const loadAuthForVerify = async (
  input: { connectionId: string; workspaceId: string },
  load: () => Promise<AuthValue>,
  refreshesFirst: boolean | undefined,
): Promise<AuthValue | undefined> => {
  const auth = await load()
  if (!(refreshesFirst && isAccessTokenExpiring(auth, REFRESH_MARGIN_MS))) {
    return auth
  }
  try {
    await refresh(input)
  } catch (err) {
    logger.warn(
      { err, connectionId: input.connectionId },
      "connection verify: the refresh before the check failed",
    )
    // `refresh` has already recorded a dead grant: a probe that still succeeds
    // must not revive the connection.
    const current = await connectionRepository.findById({
      id: input.connectionId,
    })
    if (!(current && isActiveConnectionStatus(current.status))) {
      return
    }
  }
  // Read again: a reconnect may have replaced the auth meanwhile.
  const latest = await load()
  return isAccessTokenExpiring(latest, 0) ? undefined : latest
}

/**
 * Live health check — `POST /v1/connections/{id}/verify`. Never refreshes,
 * except for a provider that asks for it (`refreshBeforeVerify`).
 */
export const verify = async (input: {
  connectionId: string
  workspaceId: string
}): Promise<ConnectionModel> => {
  const active = await loadActiveConnectionStore(input)
  const { connection, adapter, foreignKey, store } = active

  const [ownerId, checked] = await Promise.all([
    resolveOwnerId(connection),
    loadAuthForVerify(
      input,
      () => store.loadAuthByForeignKey(foreignKey, connection.workspaceId),
      adapter.provider.refreshBeforeVerify,
    ).then(async (auth) =>
      auth
        ? { auth, health: await adapter.provider.verify({ auth }) }
        : undefined,
    ),
  ])
  const health = checked?.health

  if (!checked) {
    const current = await connectionRepository.findById({ id: connection.id })
    if (!current) {
      throw notFoundException("Connection not found")
    }
    if (!isActiveConnectionStatus(current.status)) {
      return current
    }
  }
  if (health?.ok) {
    return await connectionStateService.transition({
      connectionId: connection.id,
      event: "verify.ok",
      ownerId,
    })
  }
  if (checked && health?.revoked) {
    const updated = await markRevokedIfUnchanged({
      connection,
      ownerId,
      isUnchanged: async (tx) =>
        isSameAuth(await lockStoredAuth(active, tx), checked.auth, store),
    })
    if (updated) {
      return updated
    }
    logger.info(
      { connectionId: connection.id },
      "connection verify: revoked result ignored, the auth changed while the check ran",
    )
    const current = await connectionRepository.findById({ id: connection.id })
    if (!current) {
      throw notFoundException("Connection not found")
    }
    return current
  }
  return await connectionStateService.transition({
    connectionId: connection.id,
    event: "verify.failed_non_auth",
    reason: "verify_failed",
    ownerId,
  })
}
