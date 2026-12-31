import { and, type DatabaseClient, db, eq, exists } from "../../client"
import { inboxModel, integrationApiModel } from "../../schema"
import type { InboxModel, IntegrationApiModel } from "../../types"

type WorkspaceIntegrationRef = {
  id: string
  workspaceId: string
}

export type IntegrationApiWithInboxStatus = IntegrationApiModel & {
  inbox: Pick<InboxModel, "status">
}

type UpdateIntegrationApiSettingsInput = WorkspaceIntegrationRef & {
  name?: string
  callbackUrl?: string | null
  auth: typeof integrationApiModel.$inferInsert.auth
}

type RotateIntegrationApiTokenInput = WorkspaceIntegrationRef & {
  tokenHash: string
  tokenPrefix: string
}

const workspaceIntegrationFilter = (input: WorkspaceIntegrationRef) =>
  and(
    eq(integrationApiModel.id, input.id),
    eq(integrationApiModel.workspaceId, input.workspaceId),
  )

export const integrationApiRepository = {
  async findByTokenHash(
    tokenHash: string,
    tx: DatabaseClient = db,
  ): Promise<IntegrationApiModel | null> {
    const row = await tx.query.integrationApiModel.findFirst({
      where: { tokenHash },
    })

    return row ?? null
  },

  async findByInboxId(
    inboxId: string,
    tx: DatabaseClient = db,
  ): Promise<IntegrationApiModel | null> {
    const row = await tx.query.integrationApiModel.findFirst({
      where: { inboxId },
    })

    return row ?? null
  },

  async findWorkspaceIntegration(
    input: WorkspaceIntegrationRef,
    tx: DatabaseClient = db,
  ): Promise<IntegrationApiWithInboxStatus | null> {
    const row = await tx.query.integrationApiModel.findFirst({
      where: { id: input.id, workspaceId: input.workspaceId },
      with: { inbox: { columns: { status: true } } },
    })

    return row ?? null
  },

  async listByWorkspace(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<IntegrationApiWithInboxStatus[]> {
    return await tx.query.integrationApiModel.findMany({
      where: { workspaceId },
      with: { inbox: { columns: { status: true } } },
      orderBy: { createdAt: "desc" },
    })
  },

  async updateSettings(
    input: UpdateIntegrationApiSettingsInput,
    tx: DatabaseClient = db,
  ): Promise<IntegrationApiModel | null> {
    const [row] = await tx
      .update(integrationApiModel)
      .set({
        ...(input.name !== undefined && { name: input.name }),
        ...(input.callbackUrl !== undefined && {
          callbackUrl: input.callbackUrl,
        }),
        auth: input.auth,
      })
      .where(workspaceIntegrationFilter(input))
      .returning()

    return row ?? null
  },

  /** Writes nothing and returns null unless the channel's inbox is connected. */
  async rotateToken(
    input: RotateIntegrationApiTokenInput,
    tx: DatabaseClient = db,
  ): Promise<IntegrationApiModel | null> {
    const connectedInbox = tx
      .select({ id: inboxModel.id })
      .from(inboxModel)
      .where(
        and(
          eq(inboxModel.id, integrationApiModel.inboxId),
          eq(inboxModel.status, "connected"),
        ),
      )
    const [row] = await tx
      .update(integrationApiModel)
      .set({ tokenHash: input.tokenHash, tokenPrefix: input.tokenPrefix })
      .where(and(workspaceIntegrationFilter(input), exists(connectedInbox)))
      .returning()

    return row ?? null
  },

  async deleteById(id: string, tx: DatabaseClient = db): Promise<void> {
    await tx.delete(integrationApiModel).where(eq(integrationApiModel.id, id))
  },
}
