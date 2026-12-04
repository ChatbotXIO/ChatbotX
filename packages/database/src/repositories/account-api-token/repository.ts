import {
  and,
  type DatabaseClient,
  db,
  desc,
  eq,
  isNull,
  lt,
  or,
  sql,
} from "../../client"
import {
  type AccountApiTokenScope,
  accountApiTokenScopes,
} from "../../partials/account-api-token"
import type {
  TokenHash,
  WorkspaceApiTokenPermission,
} from "../../partials/workspace-api-token"
import { accountApiTokenModel } from "../../schema"
import type { AccountApiTokenModel } from "../../types"

/** Unknown scope values (a rolled-back deploy) are dropped, never widened. */
const normalizeScopes = (scopes: string[]): AccountApiTokenScope[] =>
  scopes.flatMap((scope) => {
    const parsed = accountApiTokenScopes.safeParse(scope)
    return parsed.success ? [parsed.data] : []
  })

const normalize = (row: AccountApiTokenModel): AccountApiTokenModel => ({
  ...row,
  scopes: normalizeScopes(row.scopes),
})

const TOUCH_INTERVAL_SECONDS = 300

export const accountApiTokenRepository = {
  async findByTokenHash(
    tokenHash: TokenHash,
    tx: DatabaseClient = db,
  ): Promise<AccountApiTokenModel | undefined> {
    const row = await tx.query.accountApiTokenModel.findFirst({
      where: { tokenHash },
    })
    return row ? normalize(row) : undefined
  },

  async listByUserId(
    userId: string,
    tx: DatabaseClient = db,
  ): Promise<AccountApiTokenModel[]> {
    const rows = await tx
      .select()
      .from(accountApiTokenModel)
      .where(eq(accountApiTokenModel.userId, userId))
      .orderBy(desc(accountApiTokenModel.createdAt))
    return rows.map(normalize)
  },

  async countByUserId(
    userId: string,
    tx: DatabaseClient = db,
  ): Promise<number> {
    return await tx.$count(
      accountApiTokenModel,
      eq(accountApiTokenModel.userId, userId),
    )
  },

  /** Serializes count-then-insert per user (READ COMMITTED alone does not). */
  async lockUserTokens(userId: string, tx: DatabaseClient): Promise<void> {
    const lockKey = `account-api-tokens:${userId}`
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
    )
  },

  async insert(
    input: {
      userId: string
      name: string
      permission: WorkspaceApiTokenPermission
      tokenHash: TokenHash
      tokenPrefix: string
      scopes: AccountApiTokenScope[]
      expiresAt?: Date | null
    },
    tx: DatabaseClient = db,
  ): Promise<AccountApiTokenModel> {
    const [row] = await tx
      .insert(accountApiTokenModel)
      .values({ ...input, expiresAt: input.expiresAt ?? null })
      .returning()
    return normalize(row)
  },

  async deleteByIdForUser(
    input: { id: string; userId: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .delete(accountApiTokenModel)
      .where(
        and(
          eq(accountApiTokenModel.id, input.id),
          eq(accountApiTokenModel.userId, input.userId),
        ),
      )
      .returning({ id: accountApiTokenModel.id })
    return rows.length > 0
  },

  /** Account deletion: every credential goes in the deletion transaction. */
  async deleteAllForUser(
    userId: string,
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    const rows = await tx
      .delete(accountApiTokenModel)
      .where(eq(accountApiTokenModel.userId, userId))
      .returning({ id: accountApiTokenModel.id })
    return rows.map((row) => row.id)
  },

  /** Writes `lastUsedAt` at most once per interval, keeping the auth path read-mostly. */
  async touchLastUsed(id: string, tx: DatabaseClient = db): Promise<void> {
    await tx
      .update(accountApiTokenModel)
      .set({ lastUsedAt: sql`now()` })
      .where(
        and(
          eq(accountApiTokenModel.id, id),
          or(
            isNull(accountApiTokenModel.lastUsedAt),
            lt(
              accountApiTokenModel.lastUsedAt,
              sql`now() - make_interval(secs => ${TOUCH_INTERVAL_SECONDS})`,
            ),
          ),
        ),
      )
  },
}
