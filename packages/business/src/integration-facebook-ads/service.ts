import { db, eq, isDatabaseError } from "@chatbotx.io/database/client"
import {
  integrationFacebookAdsRepository,
  metaAdsGrantRepository,
} from "@chatbotx.io/database/repositories"
import {
  integrationFacebookAdsModel,
  integrationModel,
} from "@chatbotx.io/database/schema"
import { encryptUtils } from "@chatbotx.io/encryption"
import type { AuthValue } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import { markAuthorizationAccountsDue } from "../ads-attention/health-due"
import { requestRediscoveryAfterChange } from "../ads-sync/rediscovery"
import { BaseService } from "../base.service"
import { logger } from "../logger"
import { metaAdsGrantService } from "../meta-ads-grant"

const WORKSPACE_UNIQUE_CONSTRAINT = "IntegrationFacebookAds_workspaceId_key"

const isWorkspaceUniqueViolation = (error: unknown): boolean => {
  if (!(isDatabaseError(error) && error.cause.code === "23505")) {
    return false
  }
  return (
    "constraint" in error.cause &&
    error.cause.constraint === WORKSPACE_UNIQUE_CONSTRAINT
  )
}

/**
 * One tag per TTL class: `withCache` re-sets the tag set's expiry on every
 * write, so a 60 s list write would otherwise shorten the set that also indexes
 * the hour-long insights keys. Dropped when the connection turns invalid.
 */
export const facebookAdsCacheTags = (
  workspaceId: string,
): { lists: string; insights: string } => ({
  lists: `fb-ads:lists:${workspaceId}`,
  insights: `fb-ads:insights:${workspaceId}`,
})

class IntegrationFacebookAdsService extends BaseService {
  findByWorkspaceId(workspaceId: string) {
    return db.query.integrationFacebookAdsModel.findFirst({
      where: { workspaceId },
    })
  }

  async findByWorkspaceIdOrFail(workspaceId: string) {
    const integration = await this.findByWorkspaceId(workspaceId)
    if (!integration) {
      throw new Error("Facebook Ads integration not found")
    }
    return integration
  }

  /**
   * Connect or reconnect the workspace's Facebook Ads account. Reconnecting
   * replaces the stored token, refreshes the expiry, and clears any
   * "invalid" status set by the worker on a 190 (expired token) error.
   */
  async upsert(props: {
    workspaceId: string
    auth: AuthValue
    tokenExpiresAt: Date | null
    /** The token owner's Facebook user id; null when the lookup failed. */
    facebookUserId?: string | null
  }) {
    const encryptedAuth = await encryptUtils.encryptObject(props.auth)
    const values = {
      auth: encryptedAuth,
      // A reconnect may authorize another Facebook user: always overwritten.
      facebookUserId: props.facebookUserId ?? null,
      tokenExpiresAt: props.tokenExpiresAt,
      status: "active" as const,
    }

    const updateExisting = async () => {
      const existing = await this.findByWorkspaceId(props.workspaceId)
      if (!existing) {
        return
      }
      await db
        .update(integrationFacebookAdsModel)
        .set(values)
        .where(eq(integrationFacebookAdsModel.id, existing.id))
      return existing.id
    }

    const existingId = await updateExisting()
    if (existingId) {
      await this.invalidateGraphReads(props.workspaceId)
      await this.audit(
        "update",
        "updated the Facebook Ads integration configuration",
      )
      await requestRediscoveryAfterChange(props.workspaceId)
      await this.markAccountsDueAfterReconnect(props.workspaceId, existingId)
      return existingId
    }

    const integrationId = createId()
    const facebookAdsId = createId()
    try {
      await db.transaction(async (tx) => {
        await tx.insert(integrationModel).values({
          id: integrationId,
          workspaceId: props.workspaceId,
          integrationType: "facebookAds",
        })
        await tx.insert(integrationFacebookAdsModel).values({
          id: facebookAdsId,
          workspaceId: props.workspaceId,
          integrationId,
          ...values,
        })
      })
      await this.invalidateGraphReads(props.workspaceId)
      await this.audit("connect", "connected a new Facebook Ads integration")
      await requestRediscoveryAfterChange(props.workspaceId)
      return facebookAdsId
    } catch (error) {
      if (!isWorkspaceUniqueViolation(error)) {
        throw error
      }
      const winnerId = await updateExisting()
      if (!winnerId) {
        throw error
      }
      await this.invalidateGraphReads(props.workspaceId)
      await this.audit(
        "update",
        "updated the Facebook Ads integration configuration",
      )
      await this.markAccountsDueAfterReconnect(props.workspaceId, winnerId)
      return winnerId
    }
  }

  /**
   * Flag the connection as needing a reconnect (a Graph token error or an
   * undecryptable auth blob) — only if the row still holds the auth the caller
   * read before its Graph call, so a reconnect in between wins. Drops the
   * workspace's cached Graph reads only when the row was updated.
   */
  async markInvalidIfUnchanged(input: {
    id: string
    workspaceId: string
    authSnapshot: unknown
  }): Promise<void> {
    const updated = await metaAdsGrantRepository.markInvalidIfUnchanged(
      "integrationFacebookAds",
      input,
    )
    if (updated) {
      await this.invalidateGraphReads(input.workspaceId)
      // Its ad accounts' `reconnect` opens at the next health scan, with no sync running.
      await markAuthorizationAccountsDue({
        workspaceId: input.workspaceId,
        authorizationKind: "facebookAdsWorkspace",
        authorizationId: input.id,
      })
    }
  }

  /** A reconnect: the accounts reached through this connection resolve `reconnect` at the next health scan. */
  private async markAccountsDueAfterReconnect(
    workspaceId: string,
    facebookAdsId: string,
  ): Promise<void> {
    await markAuthorizationAccountsDue({
      workspaceId,
      authorizationKind: "facebookAdsWorkspace",
      authorizationId: facebookAdsId,
    })
  }

  /**
   * Drops the workspace's cached Graph reads (account lists and insights).
   * Always runs after a committed write, so a cache failure is logged, never
   * thrown: the entries expire on their own, while throwing would skip what
   * follows (releasing the Meta grant of a connection that is already gone).
   */
  private async invalidateGraphReads(workspaceId: string): Promise<void> {
    try {
      await this.invalidateCacheTags(
        Object.values(facebookAdsCacheTags(workspaceId)),
      )
    } catch (err) {
      logger.error({ err, workspaceId }, "Unable to drop Facebook Ads cache")
    }
  }

  /** Deletes the connection, then releases its Meta ads grant (`ads_management` / `ads_read`, unless another stored connection of the user needs them). */
  async revokeAndDisconnect(workspaceId: string): Promise<void> {
    const row =
      await integrationFacebookAdsRepository.deleteForWorkspace(workspaceId)
    if (!row) {
      return
    }
    await this.audit("disconnect", "disconnected the Facebook Ads integration")
    await this.releaseDeleted(row)
  }

  /** After the delete of `row` has committed: drops the workspace's cached Graph reads and releases the grant of exactly that row. */
  async releaseDeleted(
    row: Pick<
      typeof integrationFacebookAdsModel.$inferSelect,
      "id" | "workspaceId" | "facebookUserId" | "auth"
    >,
  ): Promise<void> {
    const { id, workspaceId, facebookUserId, auth } = row
    await this.invalidateGraphReads(workspaceId)
    await metaAdsGrantService.releaseAdsPermissionsIfUnused({
      facebookUserId,
      auth,
      exclude: { table: "integrationFacebookAds", id, workspaceId },
    })
  }
}

export const integrationFacebookAdsService = new IntegrationFacebookAdsService()
