import { type DatabaseClient, db, sql } from "@chatbotx.io/database/client"
import { connectionRepository } from "@chatbotx.io/database/repositories"
import type { ConnectionModel } from "@chatbotx.io/database/types"
import { type AuthStore, type AuthValue, SdkException } from "@chatbotx.io/sdk"
import { authExpiresAtOf } from "../connection/auth-expiry"
import { InvalidConnectionTransitionException } from "../connection/state"
import {
  connectionStateService,
  createPendingRelease,
} from "../connection/state-service"
import type { WorkspaceAuthCodec } from "../connection/store-bindings"
import { logger } from "../logger"
import { workspaceMemberService } from "../workspace-member/service"

/**
 * The {@link AuthStore} of an encrypted `auth` column. A refresh token is single
 * use and a reconnect does not take the refresh lock, so `save` and
 * `markOffline` apply only while the stored value is still the one `load` last
 * read, checked and written in one transaction that locks the Connection row and
 * then the satellite row (the lock order of LeadConnector's writers, the only
 * user of this store). The ciphertext is what
 * is compared: any write changes it, and no decryption runs under the locks.
 */
export const makeEncryptedAuthStore = <TAuth extends AuthValue>(input: {
  tableName: string
  lockKeyPrefix: string
  rowId: string
  codec: WorkspaceAuthCodec
  resolveConnection: () => Promise<ConnectionModel | undefined>
  withLock: NonNullable<AuthStore["withLock"]>
}): AuthStore<TAuth> => {
  const { tableName, rowId, codec, resolveConnection } = input
  const describeRow = `${input.lockKeyPrefix} integration ${rowId}`
  let loaded: { stored: string; workspaceId: string } | undefined

  const readRow = async (client: DatabaseClient, lock: boolean) => {
    const result = await client.execute<{ auth: unknown; workspaceId: string }>(
      sql`SELECT auth, "workspaceId" FROM ${sql.identifier(tableName)} WHERE "id" = ${rowId} LIMIT 1${sql.raw(lock ? " FOR UPDATE" : "")}`,
    )
    return result.rows[0]
  }

  const lockIfUnchanged = async (
    tx: DatabaseClient,
    connection: ConnectionModel | undefined,
    stored: string,
  ): Promise<boolean> => {
    if (connection) {
      await connectionRepository.findByIdForUpdateById(
        { id: connection.id },
        tx,
      )
    }
    const row = await readRow(tx, true)
    return row !== undefined && JSON.stringify(row.auth) === stored
  }

  return {
    load: async () => {
      const row = await readRow(db, false)
      if (!row) {
        throw new SdkException(`Unable to load auth for ${describeRow}`)
      }
      loaded = {
        stored: JSON.stringify(row.auth),
        workspaceId: row.workspaceId,
      }
      return (await codec.decode(row.auth, row.workspaceId)) as TAuth
    },
    save: async (auth: TAuth) => {
      const attempt = loaded
      if (!attempt) {
        throw new SdkException(`Auth of ${describeRow} saved before a load`)
      }
      const encoded = await codec.encode(auth, attempt.workspaceId)
      const connection = await resolveConnection()
      await db.transaction(async (tx) => {
        if (!(await lockIfUnchanged(tx, connection, attempt.stored))) {
          logger.info(
            { connectionId: connection?.id },
            "auth-store: refreshed auth discarded, the stored auth changed meanwhile",
          )
          return
        }
        await tx.execute(
          sql`UPDATE ${sql.identifier(tableName)} SET auth = ${JSON.stringify(encoded)}::jsonb WHERE "id" = ${rowId}`,
        )
        if (!connection) {
          return
        }
        try {
          await connectionStateService.recordAuthSaved({
            connectionId: connection.id,
            authExpiresAt: authExpiresAtOf(auth),
            tx,
          })
        } catch (err) {
          if (!(err instanceof InvalidConnectionTransitionException)) {
            throw err
          }
          logger.warn(
            { err, connectionId: connection.id },
            "auth-store: recordAuthSaved could not transition an inactive connection; auth was still saved",
          )
        }
      })
    },
    withLock: input.withLock,
    markOffline: async () => {
      const attempt = loaded
      const connection = await resolveConnection()
      if (!(attempt && connection)) {
        return
      }
      const ownerId = await workspaceMemberService.findOwnerUserIdByWorkspaceId(
        {
          workspaceId: connection.workspaceId,
        },
      )
      const pendingRelease = createPendingRelease()
      const applied = await db.transaction(async (tx) => {
        if (!(await lockIfUnchanged(tx, connection, attempt.stored))) {
          return false
        }
        await connectionStateService.transition({
          connectionId: connection.id,
          event: "auth.revoked",
          reason: "token_revoked",
          ownerId,
          tx,
          pendingRelease,
        })
        return true
      })
      if (applied) {
        await connectionStateService.releasePendingQuota(pendingRelease.current)
      }
    },
  }
}
