import { and, type DatabaseClient, db, eq } from "../../client"
import type { MessagingAdChannel } from "../../partials/messaging-ad"
import { messagingAdsConnectionModel } from "../../schema"
import type { MessagingAdsConnectionModel } from "../../types"

/**
 * At most one of these three is set on any real call — the caller resolves
 * `channel` -> the matching FK field (`perChannelIntegrationIdsOrNull` in
 * `@chatbotx.io/business/ads-conversion/channel-fields`, the same helper
 * `messagingAdOperationRepository` callers use). The DB CHECK constraint
 * guarantees a stored row never has more than one set; `workspaceId` is
 * REQUIRED on every lookup — the integration FK alone does not prove the
 * connection belongs to the caller's workspace (no DB-level composite FK for
 * that), see AGENTS.md invariant on `MessagingAdOperation`'s equivalent gap.
 */
type WorkspaceIntegrationFkRef = {
  workspaceId: string
  integrationWhatsappId?: string | null
  integrationMessengerId?: string | null
  integrationInstagramId?: string | null
}

type CreateMessagingAdsConnectionInput = WorkspaceIntegrationFkRef & {
  id: string
  channel: MessagingAdChannel
  auth: unknown
  facebookUserId?: string | null
}

type WorkspaceConnectionRef = {
  id: string
  workspaceId: string
}

type WorkspaceChannelRef = {
  workspaceId: string
  channel: MessagingAdChannel
}

export const messagingAdsConnectionRepository = {
  async findForIntegration(
    input: WorkspaceIntegrationFkRef,
    tx: DatabaseClient = db,
  ): Promise<MessagingAdsConnectionModel | null> {
    const row = await tx.query.messagingAdsConnectionModel.findFirst({
      where: {
        workspaceId: input.workspaceId,
        ...(input.integrationWhatsappId
          ? { integrationWhatsappId: input.integrationWhatsappId }
          : {}),
        ...(input.integrationMessengerId
          ? { integrationMessengerId: input.integrationMessengerId }
          : {}),
        ...(input.integrationInstagramId
          ? { integrationInstagramId: input.integrationInstagramId }
          : {}),
      },
    })
    return row ?? null
  },

  /**
   * Every `MessagingAdsConnection` row of one channel, workspace-scoped — the
   * per-channel union source for the Ads dashboard's ad-account filter/spend
   * fan-out (`resolveChannelAdAccountSources` in
   * `packages/business/src/ads-analytics/channel-ad-accounts.ts`). Only
   * `active` rows are returned: an `invalid` row (a prior Graph 190, or an
   * undecryptable auth blob — see `buildMessagingAdsContext`) cannot build a
   * box context, so including it here would just re-fail downstream on every
   * call.
   */
  async listForChannel(
    input: WorkspaceChannelRef,
    tx: DatabaseClient = db,
  ): Promise<MessagingAdsConnectionModel[]> {
    return await tx.query.messagingAdsConnectionModel.findMany({
      where: {
        workspaceId: input.workspaceId,
        channel: input.channel,
        status: "active",
      },
    })
  },

  /**
   * Every connection of the workspace (invalid ones included: reporting lists
   * them as "reconnect required" but never calls them) with the label source of
   * its channel integration, in ONE statement — Drizzle joins the three
   * relations laterally. Only the label columns of the integration are read.
   */
  async listForWorkspaceWithLabels(
    workspaceId: string,
    tx: DatabaseClient = db,
  ) {
    return await tx.query.messagingAdsConnectionModel.findMany({
      where: { workspaceId },
      with: {
        integrationWhatsapp: {
          columns: { name: true, displayPhoneNumber: true },
        },
        integrationMessenger: { columns: { name: true } },
        integrationInstagram: { columns: { name: true, username: true } },
      },
    })
  },

  async create(
    input: CreateMessagingAdsConnectionInput,
    tx: DatabaseClient = db,
  ): Promise<MessagingAdsConnectionModel> {
    const [row] = await tx
      .insert(messagingAdsConnectionModel)
      .values({
        id: input.id,
        workspaceId: input.workspaceId,
        channel: input.channel,
        integrationWhatsappId: input.integrationWhatsappId ?? null,
        integrationMessengerId: input.integrationMessengerId ?? null,
        integrationInstagramId: input.integrationInstagramId ?? null,
        auth: input.auth,
        facebookUserId: input.facebookUserId ?? null,
        status: "active",
      })
      .returning()
    if (!row) {
      throw new Error("Failed to create MessagingAdsConnection")
    }
    return row
  },

  /** Reconnect: replaces the stored token and clears any `invalid` status left by a prior Graph 190 error. */
  async updateAuth(
    input: WorkspaceConnectionRef & {
      auth: unknown
      facebookUserId?: string | null
    },
    tx: DatabaseClient = db,
  ): Promise<MessagingAdsConnectionModel | null> {
    const [row] = await tx
      .update(messagingAdsConnectionModel)
      // A reconnect may authorize a different Facebook user (or fail to
      // resolve one), so the previous value is always overwritten.
      .set({
        auth: input.auth,
        facebookUserId: input.facebookUserId ?? null,
        status: "active",
      })
      .where(
        and(
          eq(messagingAdsConnectionModel.id, input.id),
          eq(messagingAdsConnectionModel.workspaceId, input.workspaceId),
        ),
      )
      .returning()
    return row ?? null
  },

  /**
   * Deletes the workspace's connection of one channel integration and returns
   * the deleted row (null when there was none). Never deletes without an
   * integration FK: that would match every connection of the workspace.
   */
  async removeForIntegration(
    input: WorkspaceIntegrationFkRef,
    tx: DatabaseClient = db,
  ): Promise<MessagingAdsConnectionModel | null> {
    const {
      integrationWhatsappId,
      integrationMessengerId,
      integrationInstagramId,
    } = input
    if (
      !(
        integrationWhatsappId ||
        integrationMessengerId ||
        integrationInstagramId
      )
    ) {
      throw new Error("removeForIntegration needs an integration id")
    }
    const [row] = await tx
      .delete(messagingAdsConnectionModel)
      .where(
        and(
          eq(messagingAdsConnectionModel.workspaceId, input.workspaceId),
          integrationWhatsappId
            ? eq(
                messagingAdsConnectionModel.integrationWhatsappId,
                integrationWhatsappId,
              )
            : undefined,
          integrationMessengerId
            ? eq(
                messagingAdsConnectionModel.integrationMessengerId,
                integrationMessengerId,
              )
            : undefined,
          integrationInstagramId
            ? eq(
                messagingAdsConnectionModel.integrationInstagramId,
                integrationInstagramId,
              )
            : undefined,
        ),
      )
      .returning()
    return row ?? null
  },
}
