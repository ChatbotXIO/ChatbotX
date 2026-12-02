import { and, type DatabaseClient, db, eq, ne } from "../../client"
import {
  customDomainModel,
  tenantModel,
  userModel,
  workspaceModel,
} from "../../schema"

class TenantRepository {
  async findById(tenantId: string, client: DatabaseClient = db) {
    return await client.query.tenantModel.findFirst({
      where: { id: tenantId },
      columns: { id: true, ownerId: true, status: true },
    })
  }

  async findByOwner(ownerId: string, client: DatabaseClient = db) {
    return await client.query.tenantModel.findFirst({
      where: { ownerId },
      columns: { id: true, ownerId: true, status: true },
    })
  }

  /** True while any user other than the tenant owner still belongs to the tenant. */
  async hasSubAccounts(
    input: { tenantId: string; ownerId: string },
    client: DatabaseClient = db,
  ): Promise<boolean> {
    const [row] = await client
      .select({ id: userModel.id })
      .from(userModel)
      .where(
        and(
          eq(userModel.tenantId, input.tenantId),
          ne(userModel.id, input.ownerId),
        ),
      )
      .limit(1)
    return row !== undefined
  }

  /** True while any workspace is still attached to the tenant. */
  async hasWorkspaces(
    tenantId: string,
    client: DatabaseClient = db,
  ): Promise<boolean> {
    const [row] = await client
      .select({ id: workspaceModel.id })
      .from(workspaceModel)
      .where(eq(workspaceModel.tenantId, tenantId))
      .limit(1)
    return row !== undefined
  }

  async listCustomDomainNames(
    tenantId: string,
    client: DatabaseClient = db,
  ): Promise<string[]> {
    const rows = await client
      .select({ domain: customDomainModel.domain })
      .from(customDomainModel)
      .where(eq(customDomainModel.tenantId, tenantId))
    return rows.map((row) => row.domain)
  }

  /** Flip the status of the tenant owned by `ownerId`; returns its id. */
  async setStatusByOwner(
    ownerId: string,
    status: "active" | "suspended",
    client: DatabaseClient = db,
  ): Promise<string | undefined> {
    const [updated] = await client
      .update(tenantModel)
      .set({ status })
      .where(eq(tenantModel.ownerId, ownerId))
      .returning({ id: tenantModel.id })
    return updated?.id
  }

  async deleteById(tenantId: string, client: DatabaseClient): Promise<void> {
    await client.delete(tenantModel).where(eq(tenantModel.id, tenantId))
  }
}

export const tenantRepository = new TenantRepository()
