import { and, type DatabaseClient, db, desc, eq, sql } from "../../client"
import {
  platformAiChargeModel as charge,
  workspaceModel as workspace,
} from "../../schema"

/** All identities come from the authenticated caller, never report input. */
export type CustomerAiUsageScope = {
  tenantId: string
  ownerId: string
}
export type CustomerAiUsageFilter = CustomerAiUsageScope & {
  from: string
  to: string
  filterWorkspaceId?: string
  feature?: string
  status?: "pending" | "settled" | "failed"
  free?: boolean
}
export type CustomerAiUsageCursor = { createdAt: string; callId: string }

export const customerAiUsageConditions = (f: CustomerAiUsageFilter) =>
  and(
    eq(charge.tenantId, f.tenantId),
    eq(charge.ownerId, f.ownerId),
    f.filterWorkspaceId === undefined
      ? undefined
      : eq(charge.workspaceId, f.filterWorkspaceId),
    sql`${charge.createdAt} >= (${f.from}::date::timestamp AT TIME ZONE 'UTC')`,
    sql`${charge.createdAt} < ((${f.to}::date + 1)::timestamp AT TIME ZONE 'UTC')`,
    f.feature === undefined ? undefined : eq(charge.feature, f.feature),
    f.status === undefined ? undefined : eq(charge.status, f.status),
    f.free === undefined ? undefined : eq(charge.free, f.free),
  )

// Only current owners get current metadata. A retained payer snapshot never
// grants access to the new owner's workspace name (or deleted metadata).
const visibleWorkspaceJoin = (scope: CustomerAiUsageScope) =>
  and(
    eq(workspace.id, charge.workspaceId),
    eq(workspace.tenantId, scope.tenantId),
    eq(workspace.ownerId, scope.ownerId),
    sql`${workspace.scheduledDeletionAt} IS NULL`,
  )

const customerColumns = {
  callId: charge.callId,
  workspaceId: charge.workspaceId,
  workspaceName: workspace.name,
  feature: charge.feature,
  status: charge.status,
  free: charge.free,
  creditsCharged: charge.creditsCharged,
  createdAt: charge.createdAt,
  completedAt: charge.completedAt,
}

const totals = () => ({
  creditsCharged: sql<string>`coalesce(sum(${charge.creditsCharged}) FILTER (WHERE ${charge.status} = 'settled'), 0)::text`,
  calls: sql<number>`count(*)::int`,
  settled: sql<number>`count(*) FILTER (WHERE ${charge.status} = 'settled')::int`,
  pending: sql<number>`count(*) FILTER (WHERE ${charge.status} = 'pending')::int`,
  failed: sql<number>`count(*) FILTER (WHERE ${charge.status} = 'failed')::int`,
  freeCalls: sql<number>`count(*) FILTER (WHERE ${charge.status} = 'settled' AND ${charge.creditsCharged} = 0)::int`,
})

export const customerAiUsageRepository = {
  async listWorkspaces(
    scope: CustomerAiUsageScope & { from: string; to: string },
    options: { search?: string; cursor?: string },
    limit: number,
    tx: DatabaseClient = db,
  ) {
    return await tx
      .select({
        workspaceId: charge.workspaceId,
        workspaceName: workspace.name,
      })
      .from(charge)
      .leftJoin(workspace, visibleWorkspaceJoin(scope))
      .where(
        and(
          customerAiUsageConditions(scope),
          options.cursor === undefined
            ? undefined
            : sql`${charge.workspaceId} > ${options.cursor}::numeric`,
          options.search
            ? sql`(strpos(lower(coalesce(${workspace.name}, '')), lower(${options.search})) > 0 OR strpos(${charge.workspaceId}::text, ${options.search}) > 0)`
            : undefined,
        ),
      )
      .groupBy(charge.workspaceId, workspace.name)
      .orderBy(charge.workspaceId)
      .limit(limit)
  },
  async list(
    filter: CustomerAiUsageFilter,
    limit: number,
    cursor?: CustomerAiUsageCursor,
    tx: DatabaseClient = db,
  ) {
    return await tx
      .select(customerColumns)
      .from(charge)
      .leftJoin(workspace, visibleWorkspaceJoin(filter))
      .where(
        and(
          customerAiUsageConditions(filter),
          cursor === undefined
            ? undefined
            : sql`(${charge.createdAt}, ${charge.callId}) < (${cursor.createdAt}::timestamptz, ${cursor.callId})`,
        ),
      )
      .orderBy(desc(charge.createdAt), desc(charge.callId))
      .limit(limit)
  },

  async detail(
    filter: CustomerAiUsageFilter,
    callId: string,
    tx: DatabaseClient = db,
  ) {
    const [row] = await tx
      .select(customerColumns)
      .from(charge)
      .leftJoin(workspace, visibleWorkspaceJoin(filter))
      .where(and(customerAiUsageConditions(filter), eq(charge.callId, callId)))
      .limit(1)
    return row ?? null
  },

  async overview(filter: CustomerAiUsageFilter, client: DatabaseClient = db) {
    // One snapshot: pending settlement cannot make the total disagree with its
    // chart/allocation during this response. No legacy usage joins.
    return await client.transaction(
      async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = '15s'`)
        const [total] = await tx
          .select(totals())
          .from(charge)
          .where(customerAiUsageConditions(filter))
        const day = sql<string>`to_char(${charge.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`
        const days = await tx
          .select({ day, ...totals() })
          .from(charge)
          .where(customerAiUsageConditions(filter))
          .groupBy(day)
          .orderBy(day)
        // Bound allocations to 100 named groups plus one exact numeric remainder.
        const grouped = tx.$with("usage_groups").as(
          tx
            .select({
              workspaceId: charge.workspaceId,
              credits:
                sql<string>`coalesce(sum(${charge.creditsCharged}) FILTER (WHERE ${charge.status} = 'settled'), 0)`.as(
                  "credits",
                ),
              calls: sql<number>`count(*)::int`.as("calls"),
            })
            .from(charge)
            .where(customerAiUsageConditions(filter))
            .groupBy(charge.workspaceId),
        )
        const ranked = tx.$with("ranked_usage").as(
          tx
            .with(grouped)
            .select({
              workspaceId: grouped.workspaceId,
              credits: grouped.credits,
              calls: grouped.calls,
              rank: sql<number>`row_number() over (order by ${grouped.credits} desc, ${grouped.workspaceId})`.as(
                "rank",
              ),
            })
            .from(grouped),
        )
        const groupId = sql<
          string | null
        >`CASE WHEN ${ranked.rank} <= 100 THEN ${ranked.workspaceId} ELSE NULL END`
        const allocations = await tx
          .with(grouped, ranked)
          .select({
            workspaceId: groupId,
            creditsCharged: sql<string>`sum(${ranked.credits})::text`,
            calls: sql<number>`sum(${ranked.calls})::int`,
            workspaceName: sql<string | null>`max(${workspace.name})`,
          })
          .from(ranked)
          .leftJoin(
            workspace,
            and(
              eq(workspace.id, ranked.workspaceId),
              eq(workspace.tenantId, filter.tenantId),
              eq(workspace.ownerId, filter.ownerId),
              sql`${workspace.scheduledDeletionAt} IS NULL`,
              sql`${ranked.rank} <= 100`,
            ),
          )
          .groupBy(groupId)
          .orderBy(sql`sum(${ranked.credits}) desc`)
        const features = await tx
          .select({ feature: charge.feature, ...totals() })
          .from(charge)
          .where(customerAiUsageConditions(filter))
          .groupBy(charge.feature)
          .orderBy(charge.feature)
        return { total, days, allocations, features }
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    )
  },
}

export type CustomerAiUsageRow = Awaited<
  ReturnType<typeof customerAiUsageRepository.list>
>[number]
