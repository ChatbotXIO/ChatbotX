import {
  and,
  type DatabaseClient,
  db,
  eq,
  notExists,
  sql,
  sum,
} from "../../client"
import {
  workspaceBotMessageUsageModel,
  workspaceDeletionRecordModel,
  workspaceModel,
} from "../../schema"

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
   * Deployment-wide lifetime bot messages. Usage rows outlive their workspace
   * (retained billing evidence), so every row counts, deleted workspaces
   * included. A deletion record adds its materialised `botMessagesTotal` only
   * when its workspace is gone AND none of its usage rows remain (e.g. they
   * were removed with the owner): counting both would count the workspace
   * twice.
   */
  async sumLifetime(client: DatabaseClient = db): Promise<number> {
    const r = workspaceDeletionRecordModel
    const u = workspaceBotMessageUsageModel
    const [live, deleted] = await Promise.all([
      client.select({ total: sum(u.count) }).from(u),
      client
        .select({ total: sum(r.botMessagesTotal) })
        .from(r)
        .where(
          and(
            notExists(
              client
                .select({ one: sql`1` })
                .from(workspaceModel)
                .where(eq(workspaceModel.id, r.workspaceId)),
            ),
            notExists(
              client
                .select({ one: sql`1` })
                .from(u)
                .where(eq(u.workspaceId, r.workspaceId)),
            ),
          ),
        ),
    ])
    return Number(live[0]?.total ?? 0) + Number(deleted[0]?.total ?? 0)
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
