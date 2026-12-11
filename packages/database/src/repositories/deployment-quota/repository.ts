import { and, asc, type DatabaseClient, db, eq, gte, sql } from "../../client"
import {
  DEPLOYMENT_QUOTA_ID,
  deploymentQuotaModel,
  deploymentUsagePeriodModel,
} from "../../schema"
import type {
  DeploymentQuotaModel,
  DeploymentUsagePeriodModel,
} from "../../types"

/** Usage/period columns written by the deployment-quota sync (no limits exist). */
export type DeploymentQuotaUsage = Pick<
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

  /** Creates the singleton row if absent (race-safe) and returns it. */
  async getOrCreate(
    client: DatabaseClient = db,
  ): Promise<DeploymentQuotaModel> {
    await client
      .insert(deploymentQuotaModel)
      .values({ id: DEPLOYMENT_QUOTA_ID })
      .onConflictDoNothing({ target: deploymentQuotaModel.id })
    const row = await this.find(client)
    if (!row) {
      throw new Error("DeploymentQuota row could not be created")
    }
    return row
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
