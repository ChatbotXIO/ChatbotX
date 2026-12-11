import { DEPLOYMENT_QUOTA_ID } from "@chatbotx.io/utils"
import {
  and,
  asc,
  count,
  countDistinct,
  type DatabaseClient,
  db,
  eq,
  gte,
  inArray,
  type StatementTimeout,
  setLocalStatementTimeout,
  sql,
} from "../../client"
import { ACTIVE_CONNECTION_STATUSES } from "../../partials/connection"
import {
  connectionModel,
  deploymentQuotaModel,
  deploymentUsagePeriodModel,
  workspaceMemberModel,
  workspaceModel,
} from "../../schema"
import type {
  DeploymentQuotaModel,
  DeploymentUsagePeriodModel,
} from "../../types"

/** Usage/period columns written by the deployment-quota sync (no limits exist). */
type DeploymentQuotaUsage = Pick<
  DeploymentQuotaModel,
  | "workspacesUsed"
  | "channelsUsed"
  | "teamMembersUsed"
  | "contactsUsed"
  | "macUsed"
  | "botMessagesUsed"
  | "monthlyBotMessagesUsed"
  | "periodStart"
  | "periodEnd"
>

/** Figures recorded for one license and UTC month. */
export type DeploymentUsagePeriodFigures = Pick<
  DeploymentUsagePeriodModel,
  | "workspacesPeak"
  | "channelsPeak"
  | "teamMembersPeak"
  | "macUsed"
  | "monthlyBotMessagesUsed"
  | "botMessagesUsed"
>

class DeploymentQuotaRepository {
  find(client: DatabaseClient = db): Promise<DeploymentQuotaModel | null> {
    return client.query.deploymentQuotaModel
      .findFirst({ where: { id: DEPLOYMENT_QUOTA_ID } })
      .then((row) => row ?? null)
  }

  /** Creates the singleton row if absent (race-safe). */
  async ensureRow(client: DatabaseClient = db): Promise<void> {
    await client
      .insert(deploymentQuotaModel)
      .values({ id: DEPLOYMENT_QUOTA_ID })
      .onConflictDoNothing({ target: deploymentQuotaModel.id })
  }

  /**
   * Source-of-truth resource counts across every workspace on the
   * deployment, for the reconcile: workspaces, active channels and distinct
   * team members. Contacts are not counted here: they have no license limit
   * and a deployment-wide `Contact` count is too costly to run every minute.
   */
  async countResources(
    client: DatabaseClient = db,
    options: { statementTimeout?: StatementTimeout } = {},
  ): Promise<{
    workspacesUsed: number
    channelsUsed: number
    teamMembersUsed: number
  }> {
    const { statementTimeout } = options
    if (statementTimeout) {
      // Bounded: callers hold external locks while counting, so a hung
      // statement must fail before the lock lifetime ends.
      return db.transaction(async (tx) => {
        await setLocalStatementTimeout(tx, statementTimeout)
        return this.countResources(tx)
      })
    }
    const [[workspaces], [channels], teamMembersUsed] = await Promise.all([
      client.select({ count: count() }).from(workspaceModel),
      client
        .select({ count: count() })
        .from(connectionModel)
        .innerJoin(
          workspaceModel,
          eq(connectionModel.workspaceId, workspaceModel.id),
        )
        .where(
          and(
            eq(connectionModel.kind, "channel"),
            inArray(connectionModel.status, ACTIVE_CONNECTION_STATUSES),
          ),
        ),
      this.countTeamMembers(client),
    ])
    return {
      workspacesUsed: workspaces?.count ?? 0,
      channelsUsed: channels?.count ?? 0,
      teamMembersUsed,
    }
  }

  /** Distinct members across every workspace on the deployment. */
  async countTeamMembers(client: DatabaseClient = db): Promise<number> {
    const [row] = await client
      .select({ count: countDistinct(workspaceMemberModel.userId) })
      .from(workspaceMemberModel)
      .innerJoin(
        workspaceModel,
        eq(workspaceMemberModel.workspaceId, workspaceModel.id),
      )
    return row?.count ?? 0
  }

  /** Assigns the reconciled usage and period (insert-or-update). */
  async upsertUsage(
    usage: DeploymentQuotaUsage,
    client: DatabaseClient = db,
  ): Promise<void> {
    const now = new Date()
    await client
      .insert(deploymentQuotaModel)
      .values({ id: DEPLOYMENT_QUOTA_ID, ...usage, syncedAt: now })
      .onConflictDoUpdate({
        target: deploymentQuotaModel.id,
        set: { ...usage, syncedAt: now, updatedAt: now },
      })
  }

  /**
   * Records one license's usage for one UTC month. Every figure keeps the
   * highest value ever recorded (`GREATEST`), so a later, lower reading (a
   * deleted workspace, a reset counter) never lowers a reported figure.
   */
  async recordPeriod(
    input: {
      licenseId: string
      periodStart: Date
      periodEnd: Date
      figures: DeploymentUsagePeriodFigures
    },
    client: DatabaseClient = db,
  ): Promise<void> {
    const { licenseId, periodStart, periodEnd, figures } = input
    const now = new Date()
    const t = deploymentUsagePeriodModel
    const greatest = (column: keyof DeploymentUsagePeriodFigures) =>
      sql`GREATEST(${t[column]}, excluded.${sql.identifier(column)})`
    await client
      .insert(t)
      .values({
        licenseId,
        periodStart,
        periodEnd,
        observedAt: now,
        ...figures,
      })
      .onConflictDoUpdate({
        target: [t.licenseId, t.periodStart],
        set: {
          periodEnd,
          observedAt: now,
          updatedAt: now,
          workspacesPeak: greatest("workspacesPeak"),
          channelsPeak: greatest("channelsPeak"),
          teamMembersPeak: greatest("teamMembersPeak"),
          macUsed: greatest("macUsed"),
          monthlyBotMessagesUsed: greatest("monthlyBotMessagesUsed"),
          botMessagesUsed: greatest("botMessagesUsed"),
        },
      })
  }

  /** A license's recorded months starting at or after `since`, oldest first. */
  async listPeriods(
    licenseId: string,
    since: Date,
    client: DatabaseClient = db,
  ): Promise<DeploymentUsagePeriodModel[]> {
    return await client
      .select()
      .from(deploymentUsagePeriodModel)
      .where(
        and(
          eq(deploymentUsagePeriodModel.licenseId, licenseId),
          gte(deploymentUsagePeriodModel.periodStart, since),
        ),
      )
      .orderBy(asc(deploymentUsagePeriodModel.periodStart))
  }
}

export const deploymentQuotaRepository = new DeploymentQuotaRepository()
