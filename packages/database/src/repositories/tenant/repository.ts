import {
  and,
  count,
  type DatabaseClient,
  db,
  eq,
  isNotNull,
  ne,
  sql,
} from "../../client"
import {
  customDomainModel,
  templateModel,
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

  /**
   * Live sub-account count for a tenant: every non-anonymous user other than
   * the owner. Source of truth for `UserQuota.subAccountsUsed` recounts.
   */
  async countSubAccounts(
    input: { tenantId: string; ownerId: string },
    client: DatabaseClient = db,
  ): Promise<number> {
    const [row] = await client
      .select({ total: count() })
      .from(userModel)
      .where(
        and(
          eq(userModel.tenantId, input.tenantId),
          ne(userModel.id, input.ownerId),
          eq(userModel.isAnonymous, false),
        ),
      )
    return row?.total ?? 0
  }

  /**
   * True while any user other than the tenant owner, or any workspace, is still
   * attached to the tenant. One round-trip for the purge guard.
   */
  async hasDependents(
    input: { tenantId: string; ownerId: string },
    client: DatabaseClient = db,
  ): Promise<boolean> {
    const result = await client.execute<{ found: boolean }>(sql`
      SELECT (
        EXISTS (
          SELECT 1 FROM ${userModel}
          WHERE ${userModel.tenantId} = ${input.tenantId}
            AND ${userModel.id} <> ${input.ownerId}
        )
        OR EXISTS (
          SELECT 1 FROM ${workspaceModel}
          WHERE ${workspaceModel.tenantId} = ${input.tenantId}
        )
        OR EXISTS (
          SELECT 1 FROM ${templateModel}
          WHERE ${templateModel.tenantId} = ${input.tenantId}
        )
      ) AS found
    `)
    return Boolean(result.rows[0]?.found)
  }

  /**
   * Tenants whose owner asked for account deletion. Reads the small `Tenant`
   * table and joins the owner by primary key, so it never scans `User`.
   */
  async listDeletingOwnerTenants(
    client: DatabaseClient = db,
  ): Promise<Array<{ tenantId: string; ownerId: string }>> {
    const rows = await client
      .select({ tenantId: tenantModel.id, ownerId: userModel.id })
      .from(tenantModel)
      .innerJoin(userModel, eq(userModel.id, tenantModel.ownerId))
      .where(isNotNull(userModel.deletionRequestedAt))
    return rows
  }

  /** Deletes the tenant's custom domains and returns their names. */
  async deleteCustomDomains(
    tenantId: string,
    client: DatabaseClient,
  ): Promise<string[]> {
    const rows = await client
      .delete(customDomainModel)
      .where(eq(customDomainModel.tenantId, tenantId))
      .returning({ domain: customDomainModel.domain })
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

  /** Update the tenant owned by `ownerId`; returns its id, or undefined when none exists. */
  async updateByOwner(
    ownerId: string,
    data: Partial<typeof tenantModel.$inferInsert>,
    client: DatabaseClient = db,
  ): Promise<string | undefined> {
    const [updated] = await client
      .update(tenantModel)
      .set(data)
      .where(eq(tenantModel.ownerId, ownerId))
      .returning({ id: tenantModel.id })
    return updated?.id
  }

  /** Update the tenant with `tenantId`; returns its id, or undefined when none exists. */
  async updateById(
    tenantId: string,
    data: Partial<typeof tenantModel.$inferInsert>,
    client: DatabaseClient = db,
  ): Promise<string | undefined> {
    const [updated] = await client
      .update(tenantModel)
      .set(data)
      .where(eq(tenantModel.id, tenantId))
      .returning({ id: tenantModel.id })
    return updated?.id
  }

  /**
   * Activate the owner's tenant unless the owner asked to delete their account.
   * The deletion check is part of the UPDATE so it cannot race the request
   * transaction that suspends the tenant. Returns the id when activated.
   */
  async activateByOwnerUnlessDeleting(
    ownerId: string,
    client: DatabaseClient = db,
  ): Promise<string | undefined> {
    const [updated] = await client
      .update(tenantModel)
      .set({ status: "active" })
      .where(
        and(
          eq(tenantModel.ownerId, ownerId),
          sql`NOT EXISTS (
            SELECT 1 FROM ${userModel}
            WHERE ${userModel.id} = ${ownerId}
              AND ${userModel.deletionRequestedAt} IS NOT NULL
          )`,
        ),
      )
      .returning({ id: tenantModel.id })
    return updated?.id
  }

  /**
   * Sets the tenant's AI Platform markup (basis points). The `Tenant` CHECK
   * rejects values outside 0–`AI_CREDIT_MARKUP_BPS_MAX`. `undefined` = no such tenant.
   */
  async setTenantAiCreditMarkup(
    input: { tenantId: string; aiCreditMarkupBps: number },
    client: DatabaseClient = db,
  ): Promise<
    | { id: string; ownerId: string | null; aiCreditMarkupBps: number }
    | undefined
  > {
    const [updated] = await client
      .update(tenantModel)
      .set({ aiCreditMarkupBps: input.aiCreditMarkupBps })
      .where(eq(tenantModel.id, input.tenantId))
      .returning({
        id: tenantModel.id,
        ownerId: tenantModel.ownerId,
        aiCreditMarkupBps: tenantModel.aiCreditMarkupBps,
      })
    return updated
  }

  async deleteById(tenantId: string, client: DatabaseClient): Promise<void> {
    await client.delete(tenantModel).where(eq(tenantModel.id, tenantId))
  }

  /**
   * Locks the tenant row until the surrounding transaction ends, so writers of
   * data hung off the tenant (e.g. its business profile) run one at a time.
   * `false` when the tenant does not exist.
   */
  async lockById(tenantId: string, tx: DatabaseClient): Promise<boolean> {
    const rows = await tx
      .select({ id: tenantModel.id })
      .from(tenantModel)
      .where(eq(tenantModel.id, tenantId))
      // NO KEY UPDATE still serialises lockers but, unlike UPDATE, does not
      // block the FOR KEY SHARE every User/Workspace insert takes on the tenant.
      .for("no key update")
    return rows.length > 0
  }
}

export const tenantRepository = new TenantRepository()
