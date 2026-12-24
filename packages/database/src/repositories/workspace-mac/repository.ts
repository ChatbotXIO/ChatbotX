import {
  and,
  type DatabaseClient,
  db,
  eq,
  gt,
  inArray,
  isNull,
  or,
  sum,
} from "../../client"
import { workspaceMacModel, workspaceModel } from "../../schema"
import { poolWorkspaceScope } from "../workspace/pool-scope"

class WorkspaceMacRepository {
  /**
   * MAC of the ledger rows of the usage month starting at `periodStart`.
   * `poolOwnerId`: also include the root-tenant workspaces this owner holds
   * (a reseller owner's platform-host workspaces share their tenant's pool).
   */
  async sumForTenant(
    input: { tenantId: string; poolOwnerId?: string; periodStart: Date },
    client: DatabaseClient = db,
  ): Promise<number> {
    const { tenantId, poolOwnerId } = input
    const tenantWorkspaces = client
      .select({ id: workspaceModel.id })
      .from(workspaceModel)
      .where(
        poolOwnerId
          ? poolWorkspaceScope(poolOwnerId, tenantId)
          : eq(workspaceModel.tenantId, tenantId),
      )
    const [row] = await client
      .select({ total: sum(workspaceMacModel.macCount) })
      .from(workspaceMacModel)
      .where(
        and(
          or(
            eq(workspaceMacModel.tenantId, tenantId),
            poolOwnerId
              ? inArray(workspaceMacModel.workspaceId, tenantWorkspaces)
              : undefined,
            poolOwnerId
              ? undefined
              : and(
                  isNull(workspaceMacModel.tenantId),
                  inArray(workspaceMacModel.workspaceId, tenantWorkspaces),
                ),
          ),
          eq(workspaceMacModel.periodStart, input.periodStart),
        ),
      )

    return Number(row?.total ?? 0)
  }

  /** Deployment-wide MAC for the exact period (enterprise license pool). */
  async sumForPeriod(
    periodStart: Date,
    client: DatabaseClient = db,
  ): Promise<number> {
    const [row] = await client
      .select({ total: sum(workspaceMacModel.macCount) })
      .from(workspaceMacModel)
      .where(
        and(
          eq(workspaceMacModel.periodStart, periodStart),
          // Pool rows (`periodEnd = periodStart`) repeat an owner's contacts.
          gt(workspaceMacModel.periodEnd, workspaceMacModel.periodStart),
        ),
      )
    return Number(row?.total ?? 0)
  }

  /** MAC of the owner's ledger rows of the usage month starting at `periodStart`. */
  async sumForOwner(
    input: { ownerId: string; periodStart: Date },
    client: DatabaseClient = db,
  ): Promise<number> {
    const ownedWorkspaces = client
      .select({ id: workspaceModel.id })
      .from(workspaceModel)
      .where(eq(workspaceModel.ownerId, input.ownerId))
    const [row] = await client
      .select({ total: sum(workspaceMacModel.macCount) })
      .from(workspaceMacModel)
      .where(
        and(
          or(
            eq(workspaceMacModel.ownerId, input.ownerId),
            and(
              isNull(workspaceMacModel.ownerId),
              inArray(workspaceMacModel.workspaceId, ownedWorkspaces),
            ),
          ),
          eq(workspaceMacModel.periodStart, input.periodStart),
        ),
      )

    return Number(row?.total ?? 0)
  }
}

export const workspaceMacRepository = new WorkspaceMacRepository()
