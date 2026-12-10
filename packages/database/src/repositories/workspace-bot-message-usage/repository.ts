import { type DatabaseClient, db, eq, sql, sum } from "../../client"
import { workspaceBotMessageUsageModel } from "../../schema"

class WorkspaceBotMessageUsageRepository {
  /** Deployment-wide bot messages sent in the exact period (monthly metric). */
  async sumForPeriod(
    periodStart: Date,
    client: DatabaseClient = db,
  ): Promise<number> {
    const [row] = await client
      .select({ total: sum(workspaceBotMessageUsageModel.count) })
      .from(workspaceBotMessageUsageModel)
      .where(eq(workspaceBotMessageUsageModel.periodStart, periodStart))
    return Number(row?.total ?? 0)
  }

  /**
   * Deployment-wide lifetime bot messages: every live workspace's periods plus
   * the periods preserved in deletion records of workspaces that no longer
   * exist (so deleting a workspace does not free lifetime capacity).
   */
  async sumLifetime(client: DatabaseClient = db): Promise<number> {
    const [live, deleted] = await Promise.all([
      client
        .select({ total: sum(workspaceBotMessageUsageModel.count) })
        .from(workspaceBotMessageUsageModel),
      client.execute<{ total: string | null }>(sql`
        SELECT COALESCE(SUM((period->>'count')::bigint), 0) AS total
        FROM "WorkspaceDeletionRecord" r,
          jsonb_array_elements(r."usageSnapshot"->'botMessages') AS period
        WHERE NOT EXISTS (SELECT 1 FROM "Workspace" w WHERE w."id" = r."workspaceId")
      `),
    ])
    return Number(live[0]?.total ?? 0) + Number(deleted.rows[0]?.total ?? 0)
  }

  async increment(
    input: {
      count: number
      ownerId: string
      periodEnd: Date
      periodStart: Date
      tenantId: string
      workspaceId: string
    },
    client: DatabaseClient = db,
  ): Promise<void> {
    await client
      .insert(workspaceBotMessageUsageModel)
      .values(input)
      .onConflictDoUpdate({
        target: [
          workspaceBotMessageUsageModel.workspaceId,
          workspaceBotMessageUsageModel.periodStart,
        ],
        set: {
          count: sql`${workspaceBotMessageUsageModel.count} + ${input.count}`,
          updatedAt: sql`now()`,
        },
      })
  }
}

export const workspaceBotMessageUsageRepository =
  new WorkspaceBotMessageUsageRepository()
