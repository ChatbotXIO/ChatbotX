import { isDatabaseError } from "@chatbotx.io/database/client"
import type { MessagingAdChannel } from "@chatbotx.io/database/partials"
import {
  messagingAdsConnectionRepository,
  metaAdsGrantRepository,
} from "@chatbotx.io/database/repositories"
import type { MessagingAdsConnectionModel } from "@chatbotx.io/database/types"
import { encryptUtils } from "@chatbotx.io/encryption"
import type { FacebookAdsAuthValue } from "@chatbotx.io/integration-facebook-ads"
import { createId } from "@chatbotx.io/utils"
import { markAuthorizationAccountsDue } from "../ads-attention/health-due"
import { perChannelIntegrationIdsOrNull } from "../ads-conversion/channel-fields"
import { requestRediscoveryAfterChange } from "../ads-sync/rediscovery"
import { logger } from "../logger"
import { metaAdsGrantService } from "../meta-ads-grant"
import { invalidateMessagingAdsCache } from "./graph-cache"
import { type MessagingAdsIntegrationRef, messagingAdsScope } from "./scope"

const UNIQUE_CONSTRAINTS = new Set([
  "MessagingAdsConnection_integrationWhatsappId_key",
  "MessagingAdsConnection_integrationMessengerId_key",
  "MessagingAdsConnection_integrationInstagramId_key",
])

const isIntegrationUniqueViolation = (error: unknown): boolean => {
  if (!(isDatabaseError(error) && error.cause.code === "23505")) {
    return false
  }
  return (
    "constraint" in error.cause &&
    typeof error.cause.constraint === "string" &&
    UNIQUE_CONSTRAINTS.has(error.cause.constraint)
  )
}

/**
 * Per-integration Facebook Ads connection for the messaging-ads boxes
 * (CTWA/CTM/CTID) — out/plan/ctwa-ctm-ctid-box-merge.md "Auth =
 * per-integration". Scoped by `workspaceId` + the channel's integration FK
 * on every lookup: the FK column alone does not prove the referenced
 * integration belongs to the caller's workspace (no DB-level composite FK
 * for that — v3 correction #10), so every method here takes `workspaceId`
 * and passes it straight through to the repository.
 */
class MessagingAdsConnectionService {
  findForIntegration(
    input: MessagingAdsIntegrationRef,
  ): Promise<MessagingAdsConnectionModel | null> {
    return messagingAdsConnectionRepository.findForIntegration({
      workspaceId: input.workspaceId,
      ...perChannelIntegrationIdsOrNull(input.channel, input.integrationId),
    })
  }

  /** Every active connection for one channel — see the repository method's doc comment for why this is the Ads dashboard's channel-wide union source. */
  listForChannel(input: {
    workspaceId: string
    channel: MessagingAdChannel
  }): Promise<MessagingAdsConnectionModel[]> {
    return messagingAdsConnectionRepository.listForChannel(input)
  }

  /** Every connection of the workspace, invalid ones included, with its channel integration's label columns — one query (reporting sources). */
  listForWorkspaceWithLabels(workspaceId: string) {
    return messagingAdsConnectionRepository.listForWorkspaceWithLabels(
      workspaceId,
    )
  }

  /**
   * Connect or reconnect ONE integration's messaging-ads connection.
   * Reconnecting replaces the stored token and clears any `invalid` status
   * left by `markInvalidIfUnchanged` (a prior Graph 190 error). Race-safe against a
   * concurrent first-connect for the SAME integration (two callers racing
   * `findForIntegration` -> not-found -> insert both attempt an insert; the
   * loser's insert hits the per-integration unique index and falls back to
   * an update instead of throwing) — mirrors
   * `integrationFacebookAdsService.upsert`.
   */
  async upsertFromOAuth(
    input: MessagingAdsIntegrationRef & {
      auth: FacebookAdsAuthValue
      /** The token owner's Facebook user id; null when the lookup failed. */
      facebookUserId?: string | null
    },
  ): Promise<MessagingAdsConnectionModel> {
    const fk = perChannelIntegrationIdsOrNull(
      input.channel,
      input.integrationId,
    )
    const encryptedAuth = await encryptUtils.encryptObject(input.auth)

    const existing = await messagingAdsConnectionRepository.findForIntegration({
      workspaceId: input.workspaceId,
      ...fk,
    })
    const connection = existing
      ? ((await messagingAdsConnectionRepository.updateAuth({
          id: existing.id,
          workspaceId: input.workspaceId,
          auth: encryptedAuth,
          facebookUserId: input.facebookUserId,
        })) ?? existing)
      : await this.createOrFallbackToUpdate(input, fk, encryptedAuth)

    // A reconnect may attach a token with different ad-account access —
    // never serve the previous grant's cached Graph reads after this.
    await this.invalidateGraphReads(input)
    await requestRediscoveryAfterChange(input.workspaceId)
    // A reconnect: the accounts reached through it resolve `reconnect` at the next health scan.
    await markAuthorizationAccountsDue({
      workspaceId: input.workspaceId,
      authorizationKind: "messagingAdsConnection",
      authorizationId: connection.id,
    })
    return connection
  }

  private async createOrFallbackToUpdate(
    input: MessagingAdsIntegrationRef & { facebookUserId?: string | null },
    fk: ReturnType<typeof perChannelIntegrationIdsOrNull>,
    encryptedAuth: Awaited<ReturnType<typeof encryptUtils.encryptObject>>,
  ): Promise<MessagingAdsConnectionModel> {
    try {
      return await messagingAdsConnectionRepository.create({
        id: createId(),
        workspaceId: input.workspaceId,
        channel: input.channel,
        ...fk,
        auth: encryptedAuth,
        facebookUserId: input.facebookUserId,
      })
    } catch (error) {
      if (!isIntegrationUniqueViolation(error)) {
        throw error
      }
      const winner = await messagingAdsConnectionRepository.findForIntegration({
        workspaceId: input.workspaceId,
        ...fk,
      })
      if (!winner) {
        throw error
      }
      const updated = await messagingAdsConnectionRepository.updateAuth({
        id: winner.id,
        workspaceId: input.workspaceId,
        auth: encryptedAuth,
        facebookUserId: input.facebookUserId,
      })
      return updated ?? winner
    }
  }

  /**
   * Flags the connection as needing a reconnect (a Graph token error, or a
   * decrypt/parse failure on the stored auth blob) — only if it still holds the
   * auth the caller read before its Graph call, so a reconnect in between wins.
   * Drops the connection's cached Graph reads only when the row was updated.
   */
  async markInvalidIfUnchanged(
    input: MessagingAdsIntegrationRef & { id: string; authSnapshot: unknown },
  ): Promise<void> {
    const updated = await metaAdsGrantRepository.markInvalidIfUnchanged(
      "messagingAdsConnection",
      {
        id: input.id,
        workspaceId: input.workspaceId,
        authSnapshot: input.authSnapshot,
      },
    )
    if (updated) {
      await this.invalidateGraphReads(input)
      // Its ad accounts' `reconnect` opens at the next health scan, with no sync running.
      await markAuthorizationAccountsDue({
        workspaceId: input.workspaceId,
        authorizationKind: "messagingAdsConnection",
        authorizationId: input.id,
      })
    }
  }

  /**
   * Drops the connection's cached Graph reads. Always runs after a committed
   * write, so a cache failure is logged, never thrown: the entries expire on
   * their own, while throwing would skip what follows (releasing the Meta grant
   * of a connection that is already gone).
   */
  private async invalidateGraphReads(
    input: MessagingAdsIntegrationRef,
  ): Promise<void> {
    try {
      await invalidateMessagingAdsCache(messagingAdsScope(input))
    } catch (err) {
      logger.error(
        { err, workspaceId: input.workspaceId },
        "Unable to drop messaging-ads cache",
      )
    }
  }

  /**
   * Deletes the connection, then best-effort revokes `ads_management` /
   * `ads_read` for its Facebook user when no other stored connection still
   * needs them (delete first, so concurrent disconnects cannot both skip).
   * Releases the credentials of the row the delete returned, which a reconnect
   * in between may have replaced.
   */
  async revokeAndDisconnect(input: MessagingAdsIntegrationRef): Promise<void> {
    const connection =
      await messagingAdsConnectionRepository.removeForIntegration({
        workspaceId: input.workspaceId,
        ...perChannelIntegrationIdsOrNull(input.channel, input.integrationId),
      })
    if (!connection) {
      return
    }
    await this.invalidateGraphReads(input)
    await metaAdsGrantService.releaseAdsPermissionsIfUnused({
      facebookUserId: connection.facebookUserId,
      auth: connection.auth,
      exclude: {
        table: "messagingAdsConnection",
        id: connection.id,
        workspaceId: input.workspaceId,
      },
    })
  }
}

export const messagingAdsConnectionService = new MessagingAdsConnectionService()
