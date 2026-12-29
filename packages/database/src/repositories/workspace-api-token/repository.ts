import type { EncryptedData } from "@chatbotx.io/encryption"
import { and, type DatabaseClient, db, eq, isNull, sql } from "../../client"
import { logger } from "../../logger"
import {
  type TokenHash,
  type WorkspaceApiTokenPermission,
  type WorkspaceApiTokenScope,
  workspaceApiTokenScopes,
} from "../../partials/workspace-api-token"
import { workspaceApiTokenModel } from "../../schema"
import type { WorkspaceApiTokenModel } from "../../types"

const workspaceApiTokenScopesSchema = workspaceApiTokenScopes.array().nullable()

const normalizeWorkspaceApiTokenScopes = (
  scopes: string[] | null,
): WorkspaceApiTokenScope[] | null => {
  const parsed = workspaceApiTokenScopesSchema.safeParse(scopes)
  if (parsed.success) {
    return parsed.data
  }

  logger.warn(
    { err: parsed.error },
    "Dropping unrecognized workspace API token scopes",
  )
  if (scopes === null) {
    return null
  }

  const normalizedScopes = new Set<WorkspaceApiTokenScope>()
  for (const scope of scopes) {
    const normalizedScope = workspaceApiTokenScopes.safeParse(scope)
    if (normalizedScope.success) {
      normalizedScopes.add(normalizedScope.data)
    }
  }
  return [...normalizedScopes]
}

type InsertWorkspaceApiTokenInput = {
  workspaceId: string
  tokenHash: TokenHash
  name: string
  permission: WorkspaceApiTokenPermission
  tokenPrefix: string
  // NULL/undefined = unrestricted ("All scopes"); see schema doc.
  scopes?: WorkspaceApiTokenScope[] | null
}

type InsertDefaultWorkspaceApiTokenInput = {
  workspaceId: string
  tokenHash: TokenHash
  name: string
  tokenPrefix: string
  encryptedToken: EncryptedData
}

type SetEncryptedTokenInput = {
  id: string
  workspaceId: string
  encryptedToken: EncryptedData
}

class WorkspaceApiTokenRepository {
  async findByTokenHash(
    tokenHash: TokenHash,
    tx: DatabaseClient = db,
  ): Promise<WorkspaceApiTokenModel | null> {
    const row = await tx.query.workspaceApiTokenModel.findFirst({
      where: { tokenHash },
    })

    if (!row) {
      return null
    }
    return { ...row, scopes: normalizeWorkspaceApiTokenScopes(row.scopes) }
  }

  async listByWorkspaceId(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<WorkspaceApiTokenModel[]> {
    const rows = await tx.query.workspaceApiTokenModel.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "desc" },
    })
    return rows.map((row) => ({
      ...row,
      scopes: normalizeWorkspaceApiTokenScopes(row.scopes),
    }))
  }

  async countByWorkspaceId(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<number> {
    return await tx.$count(
      workspaceApiTokenModel,
      eq(workspaceApiTokenModel.workspaceId, workspaceId),
    )
  }

  /**
   * Serializes concurrent creates for one workspace so the count-then-insert
   * in `createToken` can't let two callers both read under-cap and both
   * commit. Must be called inside the same transaction that does the count,
   * before the count — matching the `meta-catalog-item` and `appointment`
   * repositories' `pg_advisory_xact_lock` precedent.
   */
  async lockWorkspaceTokens(
    workspaceId: string,
    tx: DatabaseClient,
  ): Promise<void> {
    const lockKey = `workspace-api-tokens:${workspaceId}`
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
    )
  }

  /**
   * Locks one token by BOTH its workspace and id, so a caller that holds a
   * token id of another workspace finds nothing and revokes nothing. The
   * links a token issued are revoked before the delete (the issuer foreign key
   * would otherwise null them), so this check has to come first.
   *
   * `FOR UPDATE`, the deletion's own lock, taken first. The lock order for
   * everything that touches a link and its issuer is: issuer -> bundle ->
   * child -> session. A Connect click takes its issuer (`FOR KEY SHARE`)
   * before the bundle for exactly this reason, so it either waits here
   * holding nothing, or holds the key-share and makes this wait. Child locks
   * are `FOR NO KEY UPDATE`, so a session insert (key-share on the token, then
   * on the child) never waits for a revoke that is waiting for the token.
   */
  async lockByIdForWorkspace(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient,
  ): Promise<boolean> {
    const rows = await tx
      .select({ id: workspaceApiTokenModel.id })
      .from(workspaceApiTokenModel)
      .where(
        and(
          eq(workspaceApiTokenModel.id, input.id),
          eq(workspaceApiTokenModel.workspaceId, input.workspaceId),
        ),
      )
      .for("update")
    return rows.length > 0
  }

  async deleteByIdForWorkspace(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .delete(workspaceApiTokenModel)
      .where(
        and(
          eq(workspaceApiTokenModel.id, input.id),
          eq(workspaceApiTokenModel.workspaceId, input.workspaceId),
        ),
      )
      .returning({ id: workspaceApiTokenModel.id })

    return rows.length > 0
  }

  async insert(
    input: InsertWorkspaceApiTokenInput,
    tx: DatabaseClient = db,
  ): Promise<WorkspaceApiTokenModel> {
    const [row] = await tx
      .insert(workspaceApiTokenModel)
      .values({
        workspaceId: input.workspaceId,
        tokenHash: input.tokenHash,
        name: input.name,
        permission: input.permission,
        tokenPrefix: input.tokenPrefix,
        scopes: input.scopes ?? null,
      })
      .returning()

    return row
  }

  async findDefaultByWorkspaceId(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<WorkspaceApiTokenModel | null> {
    const row = await tx.query.workspaceApiTokenModel.findFirst({
      where: { workspaceId, isDefault: true },
    })

    if (!row) {
      return null
    }
    return { ...row, scopes: normalizeWorkspaceApiTokenScopes(row.scopes) }
  }

  /**
   * Mints the workspace's default `{{api_key}}` token. Relies on the partial
   * unique index on `(workspaceId) WHERE "isDefault"` to make concurrent
   * mint attempts safe — the loser's insert is silently dropped and returns
   * null so the caller re-selects the winner's row instead of erroring.
   */
  async insertDefault(
    input: InsertDefaultWorkspaceApiTokenInput,
    tx: DatabaseClient = db,
  ): Promise<WorkspaceApiTokenModel | null> {
    const [row] = await tx
      .insert(workspaceApiTokenModel)
      .values({
        workspaceId: input.workspaceId,
        tokenHash: input.tokenHash,
        name: input.name,
        permission: "full",
        tokenPrefix: input.tokenPrefix,
        isDefault: true,
        encryptedToken: input.encryptedToken,
      })
      .onConflictDoNothing({
        target: [workspaceApiTokenModel.workspaceId],
        where: sql`${workspaceApiTokenModel.isDefault}`,
      })
      .returning()

    return row ?? null
  }

  /**
   * Lazy-upgrades a legacy default row (backfilled from `Workspace.token`,
   * no `encryptedToken` yet) once its plaintext has been recovered. Guarded
   * so a concurrent upgrade is a no-op rather than overwriting a blob
   * encrypted under a different IV.
   */
  async setEncryptedToken(
    input: SetEncryptedTokenInput,
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(workspaceApiTokenModel)
      .set({ encryptedToken: input.encryptedToken })
      .where(
        and(
          eq(workspaceApiTokenModel.id, input.id),
          eq(workspaceApiTokenModel.workspaceId, input.workspaceId),
          isNull(workspaceApiTokenModel.encryptedToken),
        ),
      )
  }
}

export const workspaceApiTokenRepository = new WorkspaceApiTokenRepository()
