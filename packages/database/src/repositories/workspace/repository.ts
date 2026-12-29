import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  gt,
  inArray,
  isNull,
  ne,
  notExists,
  type SQL,
  sql,
} from "../../client"
import { inboxModel, workspaceModel } from "../../schema"
import type { WorkspaceModel } from "../../types"

type WorkspaceSample = {
  total: number
  workspaces: Array<{ id: string; name: string }>
}

/** First `limit` workspaces matching `where` (by id) plus the total, in one query. */
async function sampleWorkspacesWithTotal(
  where: SQL | undefined,
  limit: number,
  tx: DatabaseClient,
): Promise<WorkspaceSample> {
  const rows = await tx
    .select({
      id: workspaceModel.id,
      name: workspaceModel.name,
      total: sql<number>`count(*) over()`.mapWith(Number),
    })
    .from(workspaceModel)
    .where(where)
    .orderBy(asc(workspaceModel.id))
    .limit(limit)
  return {
    total: rows[0]?.total ?? 0,
    workspaces: rows.map(({ id, name }) => ({ id, name })),
  }
}

/** What a workspace deletion request needs from the locked row. */
export type WorkspaceDeletionRequestState = Pick<
  WorkspaceModel,
  | "id"
  | "name"
  | "scheduledDeletionAt"
  | "deletionRequestedAt"
  | "deletionRequestedById"
  | "purgeStartedAt"
>

export const workspaceRepository = {
  /**
   * The workspace's platform-support window, locked `FOR SHARE`: turning the
   * window off (an update of the row) waits for the caller's transaction, and
   * then turns off the links it wrote. Undefined when the workspace is gone.
   */
  async lockSupportAccessWindow(
    input: { workspaceId: string },
    tx: DatabaseClient,
  ) {
    const [workspace] = await tx
      .select({ supportAccessUntil: workspaceModel.supportAccessUntil })
      .from(workspaceModel)
      .where(eq(workspaceModel.id, input.workspaceId))
      .for("share")
    return workspace
  },

  /** The time zone of each given workspace in one query; an unknown id is absent. */
  async listTimezones(
    workspaceIds: string[],
    tx: DatabaseClient = db,
  ): Promise<Pick<WorkspaceModel, "id" | "timezone">[]> {
    if (workspaceIds.length === 0) {
      return []
    }

    return await tx
      .select({ id: workspaceModel.id, timezone: workspaceModel.timezone })
      .from(workspaceModel)
      .where(inArray(workspaceModel.id, workspaceIds))
  },

  /** The name of each given workspace in one query; an unknown id is absent. */
  async listNames(
    workspaceIds: string[],
    tx: DatabaseClient = db,
  ): Promise<Pick<WorkspaceModel, "id" | "name">[]> {
    if (workspaceIds.length === 0) {
      return []
    }

    return await tx
      .select({ id: workspaceModel.id, name: workspaceModel.name })
      .from(workspaceModel)
      .where(inArray(workspaceModel.id, workspaceIds))
  },

  /**
   * Takes the shared lock that fences child-table writes against a workspace
   * purge, and reports whether writing is still allowed. A purge sets
   * `purgeStartedAt` under an exclusive lock, so a writer holding this
   * `FOR KEY SHARE` through commit can never land a row after the purge drain.
   * Shared by every FK-less child table (ContactInboxPost, ContactActivity,
   * ContactKeywordMessage, ContactState).
   */
  async lockWorkspaceForChildWrite(
    input: { workspaceId: string },
    tx: DatabaseClient,
  ): Promise<boolean> {
    const result = await tx.execute<{ purgeStartedAt: Date | null }>(sql`
      SELECT "purgeStartedAt"
      FROM "Workspace"
      WHERE "id" = ${input.workspaceId}::bigint
      FOR KEY SHARE
    `)

    return result.rows[0]?.purgeStartedAt === null
  },
  /**
   * Serializes first-workspace and connect-target find-or-create per owner for
   * the life of `tx`. The shared lock key deliberately fences both flows.
   * Transaction-scoped, so the lock releases on commit/rollback and also
   * fences a caller-owned transaction a Redis lock could not.
   */
  async lockFirstWorkspace(
    input: { ownerId: string },
    tx: DatabaseClient,
  ): Promise<void> {
    const lockKey = `first-workspace:${input.ownerId}`
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
    )
  },
  /**
   * Locks one workspace row (`FOR NO KEY UPDATE`) and returns its
   * deletion-request state. Callers must pass an open transaction: the lock
   * lasts until it ends, so two concurrent schedule/cancel calls for one
   * workspace serialize on it, and so does the purge fence's `FOR UPDATE`.
   * Deliberately not `FOR UPDATE`: that is the only row lock that conflicts
   * with the `FOR KEY SHARE` every insert into a table with an FK to
   * `Workspace` takes, so it would stall those writes for the whole workspace
   * until commit. `NO KEY UPDATE` is the lock the following non-key `UPDATE`
   * takes anyway.
   */
  async findByIdForUpdate(
    input: { id: string },
    tx: DatabaseClient,
  ): Promise<WorkspaceDeletionRequestState | undefined> {
    const [row] = await tx
      .select({
        id: workspaceModel.id,
        name: workspaceModel.name,
        scheduledDeletionAt: workspaceModel.scheduledDeletionAt,
        deletionRequestedAt: workspaceModel.deletionRequestedAt,
        deletionRequestedById: workspaceModel.deletionRequestedById,
        purgeStartedAt: workspaceModel.purgeStartedAt,
      })
      .from(workspaceModel)
      .where(eq(workspaceModel.id, input.id))
      .for("no key update")
    return row
  },
  /**
   * The live workspace a user already owns — excludes a row mid soft-delete
   * (`scheduledDeletionAt` set) so `ensureFirstForOwner`'s idempotency
   * check never hands back a workspace that's about to be purged, and
   * orders by `id` (time-ordered) so a concurrent caller resolving "the"
   * first workspace agrees deterministically even if the owner somehow
   * ends up with more than one live row.
   */
  async findActiveByOwner(
    input: { ownerId: string; tenantId?: string },
    tx: DatabaseClient = db,
  ): Promise<WorkspaceModel | undefined> {
    return await tx.query.workspaceModel.findFirst({
      where: {
        ownerId: input.ownerId,
        scheduledDeletionAt: { isNull: true },
        ...(input.tenantId === undefined ? {} : { tenantId: input.tenantId }),
      },
      orderBy: { id: "asc" },
    })
  },

  /**
   * The owner's earliest live workspace with no Inbox. Connect starts can
   * safely reuse it after a replay, while a workspace that already has a
   * channel remains an immutable connect target.
   */
  async findEmptyActiveByOwner(
    input: { ownerId: string; tenantId?: string },
    tx: DatabaseClient = db,
  ): Promise<WorkspaceModel | undefined> {
    const workspaces = await tx
      .select()
      .from(workspaceModel)
      .where(
        and(
          eq(workspaceModel.ownerId, input.ownerId),
          isNull(workspaceModel.scheduledDeletionAt),
          input.tenantId === undefined
            ? undefined
            : eq(workspaceModel.tenantId, input.tenantId),
          notExists(
            tx
              .select({ one: sql`1` })
              .from(inboxModel)
              .where(eq(inboxModel.workspaceId, workspaceModel.id)),
          ),
        ),
      )
      .orderBy(asc(workspaceModel.id))
      .limit(1)

    return workspaces[0]
  },

  async listByOwner(
    input: { ownerId: string },
    tx: DatabaseClient = db,
  ): Promise<Array<{ id: string; scheduledDeletionAt: Date | null }>> {
    return await tx
      .select({
        id: workspaceModel.id,
        scheduledDeletionAt: workspaceModel.scheduledDeletionAt,
      })
      .from(workspaceModel)
      .where(eq(workspaceModel.ownerId, input.ownerId))
      .orderBy(asc(workspaceModel.id))
  },

  /**
   * Workspaces owned by the sub-accounts (users of the tenant) of a reseller,
   * excluding the reseller's own. Deleting the reseller schedules all of them.
   * Returns a page plus the total in one query.
   */
  async listTenantSubAccountWorkspaces(
    input: { limit: number; resellerId: string; tenantId: string },
    tx: DatabaseClient = db,
  ): Promise<WorkspaceSample> {
    return await sampleWorkspacesWithTotal(
      and(
        eq(workspaceModel.tenantId, input.tenantId),
        ne(workspaceModel.ownerId, input.resellerId),
      ),
      input.limit,
      tx,
    )
  },

  /** A sample of one tenant user's owned workspaces plus the total, in one query. */
  async listOwnedSample(
    input: { limit: number; ownerId: string; tenantId: string },
    tx: DatabaseClient = db,
  ): Promise<WorkspaceSample> {
    return await sampleWorkspacesWithTotal(
      and(
        eq(workspaceModel.ownerId, input.ownerId),
        eq(workspaceModel.tenantId, input.tenantId),
      ),
      input.limit,
      tx,
    )
  },

  /** Owned workspaces, keyset-paged by id (ascending). `after` is the last id of the previous page. */
  async listOwnedPage(
    input: {
      ownerId: string
      tenantId?: string
      after?: string
      limit: number
    },
    tx: DatabaseClient = db,
  ): Promise<WorkspaceModel[]> {
    return await tx
      .select()
      .from(workspaceModel)
      .where(
        and(
          eq(workspaceModel.ownerId, input.ownerId),
          input.tenantId
            ? eq(workspaceModel.tenantId, input.tenantId)
            : undefined,
          input.after ? gt(workspaceModel.id, input.after) : undefined,
        ),
      )
      .orderBy(asc(workspaceModel.id))
      .limit(input.limit)
  },
}
