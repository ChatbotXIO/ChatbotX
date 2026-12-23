import {
  and,
  countDistinct,
  type DatabaseClient,
  db,
  desc,
  eq,
  gt,
  gte,
  inArray,
  lte,
  sql,
} from "@chatbotx.io/database/client"
import type { MacEventType } from "@chatbotx.io/database/partials"
import {
  contactActiveHourlyModel,
  contactActiveMonthlyModel,
  contactInboxModel,
  inboxModel,
  workspaceMacModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { logger } from "../../lib/logger"
import {
  type AnalyticsFilter,
  normalizeAnalyticsFilters,
} from "../../schemas/common"

export type WorkspaceCounterRow = {
  workspaceMacId: string
  macCount: number
}

export type PreparedRow = {
  workspaceId: string
  contactId: string
  contactInboxId: string
  inboxId: string
  eventType: MacEventType
  occurredAt: Date
  hourBucket: Date
  periodStart: Date
  periodEnd: Date
  workspaceMacId: string
}

export type WorkspaceMacDelta = {
  workspaceMacId: string
  count: number
}

export type CountDelta = {
  id: string
  count: number
}

export type HourlyPresenceRow = {
  workspaceId: string
  contactId: string
  contactInboxId: string
  inboxId: string
  hourBucket: Date
}

type ActiveContactCount = {
  periodStart: string | undefined
  periodEnd: string | null | undefined
  macCount: number
}

export function workspaceMacKey(
  workspaceId: string,
  periodStart: Date,
  periodEnd: Date,
): string {
  return `${workspaceId}|${periodStart.toISOString()}|${periodEnd.toISOString()}`
}

/**
 * The order every writer takes `WorkspaceMac` row locks in. A claim and an
 * event batch both touch an owner row and a pool row; taking them in different
 * orders deadlocks.
 */
function byLockOrder(
  a: { workspaceId: string; periodStart: Date },
  b: { workspaceId: string; periodStart: Date },
): number {
  return (
    a.workspaceId.localeCompare(b.workspaceId) ||
    a.periodStart.getTime() - b.periodStart.getTime()
  )
}

function toIso(value: unknown): string | undefined {
  return value
    ? new Date(value as string | number | Date).toISOString()
    : undefined
}

export class MacRepository {
  async ensureWorkspaceMac(
    entries: { workspaceId: string; periodStart: Date; periodEnd: Date }[],
    client: DatabaseClient = db,
  ): Promise<Map<string, string>> {
    const result = new Map<string, string>()

    for (const entry of entries.toSorted(byLockOrder)) {
      // One row per workspace and month: a month whose end differs (a period
      // ending on day 29-31, a pool row) reuses the row with the same start.
      const [existing] = await client
        .select({ periodEnd: workspaceMacModel.periodEnd })
        .from(workspaceMacModel)
        .where(
          and(
            eq(workspaceMacModel.workspaceId, entry.workspaceId),
            eq(workspaceMacModel.periodStart, entry.periodStart),
          ),
        )
        .orderBy(desc(workspaceMacModel.periodEnd))
        .limit(1)
      const periodEnd = existing?.periodEnd ?? entry.periodEnd

      const [row] = await client
        .insert(workspaceMacModel)
        .select(
          client
            .select({
              id: sql<string>`${createId()}::bigint`.as("id"),
              createdAt: sql<Date>`now()`.as("createdAt"),
              updatedAt: sql<Date>`now()`.as("updatedAt"),
              workspaceId: workspaceModel.id,
              ownerId: workspaceModel.ownerId,
              tenantId: workspaceModel.tenantId,
              periodStart:
                sql<Date>`${entry.periodStart.toISOString()}::timestamptz`.as(
                  "periodStart",
                ),
              periodEnd: sql<Date>`${periodEnd.toISOString()}::timestamptz`.as(
                "periodEnd",
              ),
              macCount: sql<number>`0`.as("macCount"),
            })
            .from(workspaceModel)
            .where(eq(workspaceModel.id, entry.workspaceId)),
        )
        .onConflictDoUpdate({
          target: [
            workspaceMacModel.workspaceId,
            workspaceMacModel.periodStart,
            workspaceMacModel.periodEnd,
          ],
          set: {
            // A pool row that becomes an owner row, or a longer period.
            periodEnd: sql`GREATEST(${workspaceMacModel.periodEnd}, ${entry.periodEnd.toISOString()}::timestamptz)`,
            ownerId: sql`COALESCE(${workspaceMacModel.ownerId}, EXCLUDED."ownerId")`,
            tenantId: sql`COALESCE(${workspaceMacModel.tenantId}, EXCLUDED."tenantId")`,
            updatedAt: sql`now()`,
          },
        })
        .returning({
          id: workspaceMacModel.id,
          workspaceId: workspaceMacModel.workspaceId,
        })

      if (row?.id) {
        // Keyed by what was asked for, which is what callers look up.
        result.set(
          workspaceMacKey(row.workspaceId, entry.periodStart, entry.periodEnd),
          row.id,
        )
      }
    }
    return result
  }

  async upsertMonthlyPresence(
    rows: PreparedRow[],
    client: DatabaseClient = db,
  ): Promise<WorkspaceMacDelta[]> {
    if (rows.length === 0) {
      return []
    }

    const ordered = rows.toSorted(byLockOrder)
    const insertedRows = await client
      .insert(contactActiveMonthlyModel)
      .values(
        ordered.map((row) => ({
          workspaceId: row.workspaceId,
          contactId: row.contactId,
          contactInboxId: row.contactInboxId,
          periodStart: row.periodStart,
          inboxId: row.inboxId,
          workspaceMacId: row.workspaceMacId,
        })),
      )
      .onConflictDoNothing()
      .returning({ workspaceMacId: contactActiveMonthlyModel.workspaceMacId })

    const countByWorkspaceMacId = new Map<string, number>()
    for (const row of insertedRows) {
      countByWorkspaceMacId.set(
        row.workspaceMacId,
        (countByWorkspaceMacId.get(row.workspaceMacId) ?? 0) + 1,
      )
    }

    // Returned in lock order: the counters are updated in this order.
    const position = (workspaceMacId: string): number =>
      ordered.findIndex((row) => row.workspaceMacId === workspaceMacId)
    return Array.from(countByWorkspaceMacId, ([workspaceMacId, count]) => ({
      workspaceMacId,
      count,
    })).sort((a, b) => position(a.workspaceMacId) - position(b.workspaceMacId))
  }

  async upsertHourlyPresence(
    rows: HourlyPresenceRow[],
    client: DatabaseClient = db,
  ): Promise<void> {
    if (rows.length === 0) {
      return
    }

    await client
      .insert(contactActiveHourlyModel)
      .values(rows)
      .onConflictDoNothing()
  }

  /**
   * Batch-resolve `ContactInbox.inboxId` for MAC events published before
   * message-sent producers stamped `inboxId` in their event context.
   */
  async getInboxIdsByContactInboxIds(
    contactInboxIds: string[],
    client: DatabaseClient = db,
  ): Promise<Map<string, string>> {
    if (contactInboxIds.length === 0) {
      return new Map()
    }

    const rows = await client
      .select({
        contactInboxId: contactInboxModel.id,
        inboxId: contactInboxModel.inboxId,
      })
      .from(contactInboxModel)
      .where(inArray(contactInboxModel.id, contactInboxIds))

    return new Map(rows.map((row) => [row.contactInboxId, row.inboxId]))
  }

  async addWorkspaceMacCount(
    deltas: CountDelta[],
    client: DatabaseClient = db,
  ): Promise<WorkspaceCounterRow[]> {
    const counted: WorkspaceCounterRow[] = []

    for (const delta of deltas) {
      const [updated] = await client
        .update(workspaceMacModel)
        .set({
          macCount: sql`${workspaceMacModel.macCount} + ${delta.count}`,
          updatedAt: sql`now()`,
        })
        .where(eq(workspaceMacModel.id, delta.id))
        .returning({
          id: workspaceMacModel.id,
          macCount: workspaceMacModel.macCount,
        })

      if (updated) {
        counted.push({
          workspaceMacId: updated.id,
          macCount: Number(updated.macCount),
        })
      } else {
        logger.warn(
          { workspaceMacId: delta.id, count: delta.count },
          "[MacRepository] addWorkspaceMacCount: no WorkspaceMac row, increment dropped",
        )
      }
    }
    return counted
  }

  async getActiveContactCountByWorkspaceId(
    input: { workspaceId: string },
    client: DatabaseClient = db,
  ): Promise<ActiveContactCount> {
    const [row] = await client
      .select({
        periodStart: workspaceMacModel.periodStart,
        periodEnd: workspaceMacModel.periodEnd,
        macCount: workspaceMacModel.macCount,
      })
      .from(workspaceMacModel)
      .where(
        and(
          eq(workspaceMacModel.workspaceId, input.workspaceId),
          lte(workspaceMacModel.periodStart, sql`now()`),
          gt(workspaceMacModel.periodEnd, sql`now()`),
        ),
      )
      .orderBy(desc(workspaceMacModel.id))
      .limit(1)

    return {
      periodStart: toIso(row?.periodStart),
      periodEnd: toIso(row?.periodEnd) ?? null,
      macCount: row ? Number(row.macCount) : 0,
    }
  }

  /**
   * Batched variant of {@link getActiveContactCountByWorkspaceId} for the
   * scheduled `WorkspaceUsage.macUsed` reconcile: every workspace's current
   * (`periodStart <= now < periodEnd`) `WorkspaceMac.macCount` in one query,
   * instead of one round-trip per workspace. `DISTINCT ON` picks the
   * highest-id (latest) row per workspace, matching the single-workspace
   * method's `ORDER BY id DESC LIMIT 1`. Workspaces with no current period
   * row (never had MAC activity this period) are simply absent from the
   * result — callers default those to 0.
   */
  async getActiveContactCountsByWorkspaceIds(
    client: DatabaseClient = db,
  ): Promise<Map<string, number>> {
    const rows = await client
      .selectDistinctOn([workspaceMacModel.workspaceId], {
        workspaceId: workspaceMacModel.workspaceId,
        macCount: workspaceMacModel.macCount,
      })
      .from(workspaceMacModel)
      .where(
        and(
          lte(workspaceMacModel.periodStart, sql`now()`),
          gt(workspaceMacModel.periodEnd, sql`now()`),
        ),
      )
      .orderBy(workspaceMacModel.workspaceId, desc(workspaceMacModel.id))

    return new Map(rows.map((row) => [row.workspaceId, Number(row.macCount)]))
  }

  async countActiveContactsByWorkspace(
    input: { workspaceId: string; from: Date; to: Date } & AnalyticsFilter,
    client: DatabaseClient = db,
  ): Promise<number> {
    const { channels, inboxIds } = normalizeAnalyticsFilters(input)
    const [row] = await client
      .select({ value: countDistinct(contactActiveHourlyModel.contactId) })
      .from(contactActiveHourlyModel)
      .where(
        and(
          eq(contactActiveHourlyModel.workspaceId, input.workspaceId),
          gte(contactActiveHourlyModel.hourBucket, input.from),
          lte(contactActiveHourlyModel.hourBucket, input.to),
          inboxIds.length > 0
            ? inArray(contactActiveHourlyModel.inboxId, inboxIds)
            : undefined,
          // A subquery (not a join) so unfiltered reads keep counting rows of
          // deleted inboxes; the channel is only resolved when filtered on.
          channels.length > 0
            ? inArray(
                contactActiveHourlyModel.inboxId,
                client
                  .select({ id: inboxModel.id })
                  .from(inboxModel)
                  .where(
                    and(
                      eq(inboxModel.workspaceId, input.workspaceId),
                      inArray(inboxModel.channel, channels),
                    ),
                  ),
              )
            : undefined,
        ),
      )

    return row ? Number(row.value) : 0
  }

  /**
   * Which of `contactInboxIds` have a `ContactActiveMonthly` presence row for
   * `periodStart` — i.e. are MAC-active this billing period. Used to decide
   * whether deleting a contact should release a `mac` slot: releasing for a
   * contact that was never MAC-active this period would over-release the pool.
   */
  async getActiveContactInboxIds(
    input: {
      workspaceId: string
      periodStart: Date
      contactInboxIds: string[]
    },
    client: DatabaseClient = db,
  ): Promise<Set<string>> {
    if (input.contactInboxIds.length === 0) {
      return new Set()
    }

    const rows = await client
      .select({ contactInboxId: contactActiveMonthlyModel.contactInboxId })
      .from(contactActiveMonthlyModel)
      .where(
        and(
          eq(contactActiveMonthlyModel.workspaceId, input.workspaceId),
          eq(contactActiveMonthlyModel.periodStart, input.periodStart),
          inArray(
            contactActiveMonthlyModel.contactInboxId,
            input.contactInboxIds,
          ),
        ),
      )

    return new Set(rows.map((row) => row.contactInboxId))
  }
}

export const macRepository = new MacRepository()
