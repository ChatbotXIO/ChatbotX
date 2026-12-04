import {
  and,
  db,
  eq,
  exists,
  isNotNull,
  isNull,
  ne,
  or,
} from "@chatbotx.io/database/client"
import {
  integrationGoogleSheetsModel,
  integrationInstagramModel,
  integrationLineModel,
  integrationMessengerModel,
  integrationMetaCatalogModel,
  integrationModel,
  integrationThreadsModel,
  integrationTiktokModel,
  integrationWhatsappModel,
  integrationZaloModel,
  integrationZaloPersonalModel,
} from "@chatbotx.io/database/schema"
import type { IntegrationModel } from "@chatbotx.io/database/types"
import { createId } from "@chatbotx.io/utils"
import { BaseService } from "../base.service"

export type TokenRefreshErrorChannel =
  | "zalo"
  | "tiktok"
  | "instagram"
  | "instagramFacebook"
  | "messenger"
  | "whatsapp"
  | "threads"
  | "line"
  | "zaloPersonal"

export type TokenRefreshErrorIntegration = {
  id: string
  channel: TokenRefreshErrorChannel
  name: string
  error: string
}

class IntegrationService extends BaseService {
  async create(props: {
    googleSheetsAuth?: unknown
    integrationType: IntegrationModel["integrationType"]
    workspaceId: string
  }): Promise<{ id: string }> {
    const id = createId()
    await db.transaction(async (tx) => {
      await tx.insert(integrationModel).values({
        id,
        workspaceId: props.workspaceId,
        integrationType: props.integrationType,
      })
      if (props.integrationType === "googleSheets" && props.googleSheetsAuth) {
        await tx.insert(integrationGoogleSheetsModel).values({
          workspaceId: props.workspaceId,
          integrationId: id,
          auth: props.googleSheetsAuth,
        })
      }
    })
    return { id }
  }

  findByIdForWorkspace(props: {
    id: string
    workspaceId: string
  }): Promise<IntegrationModel | undefined> {
    return db.query.integrationModel.findFirst({
      where: { id: props.id, workspaceId: props.workspaceId },
    })
  }

  async listByWorkspaceId(workspaceId: string): Promise<IntegrationModel[]> {
    return await db
      .select()
      .from(integrationModel)
      .where(
        and(
          eq(integrationModel.workspaceId, workspaceId),
          or(
            ne(integrationModel.integrationType, "metaCatalog"),
            exists(
              db
                .select({ id: integrationMetaCatalogModel.id })
                .from(integrationMetaCatalogModel)
                .where(
                  and(
                    eq(
                      integrationMetaCatalogModel.integrationId,
                      integrationModel.id,
                    ),
                    isNull(integrationMetaCatalogModel.deletedAt),
                  ),
                ),
            ),
          ),
        ),
      )
  }

  /**
   * Channel integrations whose daily token-refresh cron last failed
   * (`tokenRefreshError` set on the channel's own satellite row), across
   * every channel that supports automatic refresh. Deliberately reads each
   * `Integration<Channel>.tokenRefreshError` column directly rather than
   * `Connection.lastError`: the refresh crons write the satellite column,
   * while `Connection.lastError` also represents other lifecycle failures.
   * The returned `id` is therefore the channel's own
   * `Integration<Channel>.id` — the public contract this deprecated
   * endpoint has always returned, not `Connection.id`.
   *
   * Zalo personal accounts have no token to refresh: theirs is the reason the
   * message listener stopped (`IntegrationZaloPersonal.lastError`: the proxy
   * stopped working, the session expired or was replaced), as a code the UI
   * translates.
   */
  async findTokenRefreshErrorsByWorkspaceId(
    workspaceId: string,
  ): Promise<TokenRefreshErrorIntegration[]> {
    const [
      zalos,
      tiktoks,
      instagrams,
      messengers,
      whatsapps,
      threads,
      lines,
      zaloPersonals,
    ] = await Promise.all([
      db
        .select({
          id: integrationZaloModel.id,
          name: integrationZaloModel.name,
          error: integrationZaloModel.tokenRefreshError,
        })
        .from(integrationZaloModel)
        .where(
          and(
            eq(integrationZaloModel.workspaceId, workspaceId),
            isNotNull(integrationZaloModel.tokenRefreshError),
          ),
        ),
      db
        .select({
          id: integrationTiktokModel.id,
          name: integrationTiktokModel.name,
          error: integrationTiktokModel.tokenRefreshError,
        })
        .from(integrationTiktokModel)
        .where(
          and(
            eq(integrationTiktokModel.workspaceId, workspaceId),
            isNotNull(integrationTiktokModel.tokenRefreshError),
          ),
        ),
      db
        .select({
          id: integrationInstagramModel.id,
          name: integrationInstagramModel.name,
          error: integrationInstagramModel.tokenRefreshError,
          type: integrationInstagramModel.type,
        })
        .from(integrationInstagramModel)
        .where(
          and(
            eq(integrationInstagramModel.workspaceId, workspaceId),
            isNotNull(integrationInstagramModel.tokenRefreshError),
          ),
        ),
      db
        .select({
          id: integrationMessengerModel.id,
          name: integrationMessengerModel.name,
          error: integrationMessengerModel.tokenRefreshError,
        })
        .from(integrationMessengerModel)
        .where(
          and(
            eq(integrationMessengerModel.workspaceId, workspaceId),
            isNotNull(integrationMessengerModel.tokenRefreshError),
          ),
        ),
      db
        .select({
          id: integrationWhatsappModel.id,
          name: integrationWhatsappModel.name,
          error: integrationWhatsappModel.tokenRefreshError,
        })
        .from(integrationWhatsappModel)
        .where(
          and(
            eq(integrationWhatsappModel.workspaceId, workspaceId),
            isNotNull(integrationWhatsappModel.tokenRefreshError),
          ),
        ),
      db
        .select({
          id: integrationThreadsModel.id,
          name: integrationThreadsModel.name,
          error: integrationThreadsModel.tokenRefreshError,
        })
        .from(integrationThreadsModel)
        .where(
          and(
            eq(integrationThreadsModel.workspaceId, workspaceId),
            isNotNull(integrationThreadsModel.tokenRefreshError),
          ),
        ),
      db
        .select({
          id: integrationLineModel.id,
          name: integrationLineModel.name,
          error: integrationLineModel.tokenRefreshError,
        })
        .from(integrationLineModel)
        .where(
          and(
            eq(integrationLineModel.workspaceId, workspaceId),
            isNotNull(integrationLineModel.tokenRefreshError),
          ),
        ),
      db
        .select({
          id: integrationZaloPersonalModel.id,
          name: integrationZaloPersonalModel.name,
          error: integrationZaloPersonalModel.lastError,
        })
        .from(integrationZaloPersonalModel)
        .where(
          and(
            eq(integrationZaloPersonalModel.workspaceId, workspaceId),
            isNotNull(integrationZaloPersonalModel.lastError),
          ),
        ),
    ])

    return [
      ...zalos.map((row) => ({
        id: row.id,
        channel: "zalo" as const,
        name: row.name,
        error: row.error as string,
      })),
      ...tiktoks.map((row) => ({
        id: row.id,
        channel: "tiktok" as const,
        name: row.name,
        error: row.error as string,
      })),
      ...instagrams.map((row) => ({
        id: row.id,
        channel:
          row.type === "facebook"
            ? ("instagramFacebook" as const)
            : ("instagram" as const),
        name: row.name,
        error: row.error as string,
      })),
      ...messengers.map((row) => ({
        id: row.id,
        channel: "messenger" as const,
        name: row.name,
        error: row.error as string,
      })),
      ...whatsapps.map((row) => ({
        id: row.id,
        channel: "whatsapp" as const,
        name: row.name,
        error: row.error as string,
      })),
      ...threads.map((row) => ({
        id: row.id,
        channel: "threads" as const,
        name: row.name,
        error: row.error as string,
      })),
      ...lines.map((row) => ({
        id: row.id,
        channel: "line" as const,
        name: row.name,
        error: row.error as string,
      })),
      ...zaloPersonals.map((row) => ({
        id: row.id,
        channel: "zaloPersonal" as const,
        name: row.name,
        error: row.error as string,
      })),
    ]
  }

  /**
   * Boolean gate for whether a workspace has any integration whose type is
   * in `integrationTypes` (e.g. an AI provider). The caller supplies the
   * type list — business does not depend on `@chatbotx.io/ai`.
   */
  async hasIntegrationOfTypes(props: {
    workspaceId: string
    integrationTypes: string[]
  }): Promise<boolean> {
    const existing = await db.query.integrationModel.findFirst({
      where: {
        integrationType: { in: props.integrationTypes },
        workspaceId: props.workspaceId,
      },
    })

    return !!existing
  }
}

export const integrationService = new IntegrationService()
