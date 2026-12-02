import {
  and,
  type DatabaseClient,
  db,
  desc,
  eq,
  gt,
  isNull,
  or,
  sql,
} from "../../client"
import {
  oauthClientModel,
  oauthConsentModel,
  oauthRefreshTokenModel,
  workspaceModel,
} from "../../schema"

class OAuthConsentRepository {
  /**
   * Grants the user gave, newest first. With `tenantId`, only grants bound to
   * a workspace of that tenant, plus legacy grants not yet bound to one.
   */
  async listGivenByUser({
    userId,
    now,
    tenantId,
    tx = db,
  }: {
    userId: string
    now: Date
    tenantId?: string
    tx?: DatabaseClient
  }) {
    const activeTokens = tx
      .select({
        activeUntil: sql<Date | null>`max(${oauthRefreshTokenModel.expiresAt})`
          .mapWith((value: string | Date | null) =>
            value ? new Date(value) : null,
          )
          .as("activeUntil"),
        clientId: oauthRefreshTokenModel.clientId,
        lastRefreshedAt:
          sql<Date | null>`max(${oauthRefreshTokenModel.createdAt})`
            .mapWith((value: string | Date | null) =>
              value ? new Date(value) : null,
            )
            .as("lastRefreshedAt"),
      })
      .from(oauthRefreshTokenModel)
      .where(
        and(
          eq(oauthRefreshTokenModel.userId, userId),
          gt(oauthRefreshTokenModel.expiresAt, now),
          isNull(oauthRefreshTokenModel.revoked),
        ),
      )
      .groupBy(oauthRefreshTokenModel.clientId)
      .as("activeTokens")

    return await tx
      .select({
        activeUntil: activeTokens.activeUntil,
        clientIcon: oauthClientModel.icon,
        clientId: oauthConsentModel.clientId,
        clientName: oauthClientModel.name,
        firstAuthorizedAt: oauthConsentModel.createdAt,
        lastRefreshedAt: activeTokens.lastRefreshedAt,
        scopes: oauthConsentModel.scopes,
      })
      .from(oauthConsentModel)
      .innerJoin(
        oauthClientModel,
        eq(oauthConsentModel.clientId, oauthClientModel.clientId),
      )
      .leftJoin(
        activeTokens,
        eq(oauthConsentModel.clientId, activeTokens.clientId),
      )
      .leftJoin(
        workspaceModel,
        eq(oauthConsentModel.workspaceId, workspaceModel.id),
      )
      .where(
        and(
          eq(oauthConsentModel.userId, userId),
          tenantId
            ? or(
                isNull(oauthConsentModel.workspaceId),
                eq(workspaceModel.tenantId, tenantId),
              )
            : undefined,
        ),
      )
      .orderBy(desc(oauthConsentModel.createdAt))
  }

  async findLatestGivenByUserAndClient(
    input: { userId: string; clientId: string },
    tx: DatabaseClient = db,
  ): Promise<{ workspaceId: string | null } | null> {
    const [row] = await tx
      .select({ workspaceId: oauthConsentModel.workspaceId })
      .from(oauthConsentModel)
      .where(
        and(
          eq(oauthConsentModel.userId, input.userId),
          eq(oauthConsentModel.clientId, input.clientId),
        ),
      )
      .orderBy(
        sql`${oauthConsentModel.workspaceId} IS NULL`,
        desc(oauthConsentModel.createdAt),
        desc(oauthConsentModel.id),
      )
      .limit(1)

    return row ?? null
  }

  async setWorkspaceByUserAndClient(
    input: { userId: string; clientId: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const rows = await tx
      .update(oauthConsentModel)
      .set({ workspaceId: input.workspaceId })
      .where(
        and(
          eq(oauthConsentModel.userId, input.userId),
          eq(oauthConsentModel.clientId, input.clientId),
        ),
      )
      .returning({ id: oauthConsentModel.id })

    return rows.length
  }

  async deleteByUserAndClient(
    input: { userId: string; clientId: string },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const rows = await tx
      .delete(oauthConsentModel)
      .where(
        and(
          eq(oauthConsentModel.userId, input.userId),
          eq(oauthConsentModel.clientId, input.clientId),
        ),
      )
      .returning({ id: oauthConsentModel.id })

    return rows.length
  }

  async deleteByUserId(
    userId: string,
    tx: DatabaseClient = db,
  ): Promise<number> {
    const rows = await tx
      .delete(oauthConsentModel)
      .where(eq(oauthConsentModel.userId, userId))
      .returning({ id: oauthConsentModel.id })
    return rows.length
  }
}

export const oauthConsentRepository = new OAuthConsentRepository()
