import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  exists,
  gt,
  isNotNull,
  isNull,
  ne,
  type SQL,
  sql,
} from "../../client"
import {
  facebookLeadAdsAutomationModel,
  facebookMarketingMessagesAuthModel,
  integrationFacebookAdsModel,
  integrationMessengerModel,
  messagingAdsConnectionModel,
} from "../../schema"

/** The stored Meta connections that can hold one Facebook user's ads permissions. */
export type MetaAdsGrantHolderTable =
  | "integrationFacebookAds"
  | "messagingAdsConnection"
  | "facebookMarketingMessagesAuth"

type StatefulHolderModel =
  | typeof integrationFacebookAdsModel
  | typeof messagingAdsConnectionModel
  | typeof facebookMarketingMessagesAuthModel

const holderModels = {
  integrationFacebookAds: integrationFacebookAdsModel,
  messagingAdsConnection: messagingAdsConnectionModel,
  facebookMarketingMessagesAuth: facebookMarketingMessagesAuthModel,
} satisfies Record<MetaAdsGrantHolderTable, StatefulHolderModel>

/** A stored row of one holder table. */
export type MetaAdsGrantHolderRow<
  Table extends MetaAdsGrantHolderTable = MetaAdsGrantHolderTable,
> = (typeof holderModels)[Table]["$inferSelect"]

export type IsAdsGrantHeldElsewhereInput = {
  facebookUserId: string
  /**
   * The row being disconnected; it never holds the grant against itself. Its
   * workspace scopes the "unknown owner" Lead Ads case (see below).
   */
  exclude: { table: MetaAdsGrantHolderTable; id: string; workspaceId: string }
}

// Two separate EXISTS per table, one condition each: the known user through the
// partial `facebookUserId` index, the unknown owner through the workspace index.
const holdsGrant = (
  table: MetaAdsGrantHolderTable,
  input: IsAdsGrantHeldElsewhereInput,
): SQL => {
  const model: StatefulHolderModel = holderModels[table]
  const exists_ = (holder: SQL | undefined): SQL =>
    exists(
      db
        .select({ one: sql`1` })
        .from(model)
        .where(
          input.exclude.table === table
            ? and(holder, ne(model.id, input.exclude.id))
            : holder,
        ),
    )
  // A usable row of an unknown owner (not backfilled yet) is assumed to belong
  // to this user, but only inside the workspace being disconnected: elsewhere
  // one abandoned row would block every release forever.
  return sql`(${exists_(eq(model.facebookUserId, input.facebookUserId))}
    OR ${exists_(
      and(
        isNull(model.facebookUserId),
        eq(model.status, "active"),
        eq(model.workspaceId, input.exclude.workspaceId),
      ),
    )})`
}

/**
 * A Lead Ads automation reads ad, ad-set and campaign ids, which need
 * `ads_management`. It holds the grant platform-wide when the Page's Messenger
 * integration was authorized by this user. When that user is unknown
 * (`userInfo` is NULL: stored `userInfo` always carries both user id and token),
 * it holds the grant only inside the workspace being disconnected - elsewhere
 * an unknown user would block every revoke forever.
 */
const leadAdsAutomationHoldsGrant = (
  facebookUserId: string,
  workspaceId: string,
): SQL => {
  const automationsOnPages = () =>
    db
      .select({ one: sql`1` })
      .from(facebookLeadAdsAutomationModel)
      .innerJoin(
        integrationMessengerModel,
        and(
          eq(
            integrationMessengerModel.pageId,
            facebookLeadAdsAutomationModel.pageId,
          ),
          eq(
            integrationMessengerModel.workspaceId,
            facebookLeadAdsAutomationModel.workspaceId,
          ),
        ),
      )
  // Split like `holdsGrant`: the known user is found through the expression
  // index on the Messenger integration, the unknown one through the workspace.
  // The Page's Messenger integration must belong to the automation's workspace.
  return sql`(${exists(
    automationsOnPages().where(
      and(
        isNotNull(integrationMessengerModel.userInfo),
        sql`${integrationMessengerModel.userInfo}->>'userId' = ${facebookUserId}`,
      ),
    ),
  )}
    OR ${exists(
      automationsOnPages().where(
        and(
          eq(facebookLeadAdsAutomationModel.workspaceId, workspaceId),
          sql`${integrationMessengerModel.userInfo}->>'userId' IS NULL`,
        ),
      ),
    )})`
}

export const metaAdsGrantRepository = {
  /**
   * Whether any OTHER stored connection still needs this Facebook user's
   * `ads_management` / `ads_read` grant. Deliberately platform-wide, not
   * workspace-scoped: the permission belongs to the Facebook user, who can have
   * connections in several workspaces. Returns only a boolean.
   */
  async isAdsGrantHeldElsewhere(
    input: IsAdsGrantHeldElsewhereInput,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const result = await tx.execute<{ held: boolean }>(sql`SELECT (
      ${holdsGrant("integrationFacebookAds", input)}
      OR ${holdsGrant("messagingAdsConnection", input)}
      OR ${holdsGrant("facebookMarketingMessagesAuth", input)}
      OR ${leadAdsAutomationHoldsGrant(input.facebookUserId, input.exclude.workspaceId)}
    ) AS held`)
    return result.rows[0]?.held === true
  },
  /** Backfill: one keyset page of `table`'s rows whose Facebook user is unknown, ascending by id. */
  async listMissingFacebookUserId<Table extends MetaAdsGrantHolderTable>(
    table: Table,
    input: { afterId?: string; limit: number },
    tx: DatabaseClient = db,
  ): Promise<MetaAdsGrantHolderRow<Table>[]> {
    const model: StatefulHolderModel = holderModels[table]
    const rows = await tx
      .select()
      .from(model)
      .where(
        and(
          isNull(model.facebookUserId),
          input.afterId ? gt(model.id, input.afterId) : undefined,
        ),
      )
      .orderBy(asc(model.id))
      .limit(input.limit)
    return rows as MetaAdsGrantHolderRow<Table>[]
  },

  /** Backfill: fills the Facebook user only while it is still unknown AND the row still holds the auth the caller read, so a reconnect in between (possibly of another user) is never stamped with the old token's user. */
  async setFacebookUserIdIfUnchanged(
    table: MetaAdsGrantHolderTable,
    input: { id: string; facebookUserId: string; authSnapshot: unknown },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const model: StatefulHolderModel = holderModels[table]
    const rows = await tx
      .update(model)
      .set({ facebookUserId: input.facebookUserId })
      .where(
        and(
          eq(model.id, input.id),
          isNull(model.facebookUserId),
          eq(model.auth, input.authSnapshot),
        ),
      )
      .returning({ id: model.id })
    return rows.length > 0
  },
  /**
   * Flags the row `invalid` only while it is still `active` AND still holds the
   * exact (encrypted) auth the caller read before its Graph call, so a late 190
   * from an old token cannot invalidate a token reconnected in the meantime.
   * Returns whether the row was updated.
   */
  async markInvalidIfUnchanged(
    table: MetaAdsGrantHolderTable,
    input: { id: string; workspaceId: string; authSnapshot: unknown },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const model: StatefulHolderModel = holderModels[table]
    const rows = await tx
      .update(model)
      .set({ status: "invalid" })
      .where(
        and(
          eq(model.id, input.id),
          eq(model.workspaceId, input.workspaceId),
          eq(model.status, "active"),
          eq(model.auth, input.authSnapshot),
        ),
      )
      .returning({ id: model.id })
    return rows.length > 0
  },
}
