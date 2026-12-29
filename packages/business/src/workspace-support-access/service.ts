import {
  and,
  db,
  desc,
  eq,
  ilike,
  isNotNull,
  lt,
  or,
  sql,
} from "@chatbotx.io/database/client"
import { connectLinkBundleRepository } from "@chatbotx.io/database/repositories"
import {
  tenantModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import {
  getPaginationWithDefaults,
  likeContains,
} from "@chatbotx.io/database/utils"
import { addDays } from "date-fns"
import { dispatchAuditRecord } from "../audit/dispatcher"
import { BaseService } from "../base.service"
import { notFoundException } from "../errors"
import { logger } from "../logger"
import type { PaginatedResult } from "../types"

export const SUPPORT_ACCESS_WINDOW_DAYS = 7
const CLEAR_EXPIRED_BATCH_SIZE = 100

type SupportAccessAuditAction =
  | "support_access_enabled"
  | "support_access_disabled"

type ListWorkspacesInput = {
  page?: number | null
  perPage?: number | null
  keyword?: string
}

export type WorkspaceSupportAccessList = PaginatedResult<{
  id: string
  name: string
  ownerId: string
  ownerName: string | null
  ownerEmail: string
  tenantId: string
  tenantName: string | null
  createdAt: Date
  supportAccessUntil: Date | null
  scheduledDeletionAt: Date | null
  purgeStartedAt: Date | null
}>

export class WorkspaceSupportAccessService extends BaseService {
  private auditAndLog(props: {
    action: SupportAccessAuditAction
    detail: string
    userId: string
    workspaceId: string
  }) {
    const { action, detail, userId, workspaceId } = props
    logger.info({ action, userId, workspaceId }, detail)
    return dispatchAuditRecord({ action, detail, userId, workspaceId })
  }

  /**
   * Writes the window and, in the same transaction, turns off every connect
   * link a support session issued in this workspace: such a link lives only as
   * long as the window it was made in, so neither closing the window nor
   * opening a new one may revive it. The row is updated first, so a link being
   * issued (which holds the row `FOR SHARE`) either commits before this
   * revokes or finds the window closed.
   */
  private async writeWindow(props: {
    workspaceId: string
    supportAccessUntil: Date | null
  }): Promise<void> {
    const { workspaceId, supportAccessUntil } = props
    await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(workspaceModel)
        .set({ supportAccessUntil })
        .where(eq(workspaceModel.id, workspaceId))
        .returning({ id: workspaceModel.id })
      if (!updated) {
        throw notFoundException("Workspace not found")
      }
      await connectLinkBundleRepository.revokeBySupportIssuers(
        { workspaceId },
        tx,
      )
    })
  }

  /**
   * Owner opt-in: turns the Settings → General switch on for
   * `SUPPORT_ACCESS_WINDOW_DAYS`. Does not go through `workspaceService.update`
   * — that would also emit a generic "updated the workspace configuration"
   * audit row alongside this dedicated one.
   */
  async enable(props: {
    workspaceId: string
    actorUserId: string
  }): Promise<void> {
    const { workspaceId, actorUserId } = props

    const supportAccessUntil = addDays(new Date(), SUPPORT_ACCESS_WINDOW_DAYS)

    await this.writeWindow({ workspaceId, supportAccessUntil })

    await this.invalidateCacheTags([`workspaces:${workspaceId}`])

    await this.auditAndLog({
      action: "support_access_enabled",
      detail: `enabled platform support access for workspace ${workspaceId} until ${supportAccessUntil.toISOString()}`,
      userId: actorUserId,
      workspaceId,
    })
  }

  /**
   * Owner opt-out: turns the switch off immediately. Access is a synthetic
   * membership resolved fresh on every request from `supportAccessUntil`
   * (see `resolveWorkspaceMembership`), so clearing this column alone ends
   * every in-progress support session — there is no separate row to revoke.
   */
  async disable(props: {
    workspaceId: string
    actorUserId: string
  }): Promise<void> {
    const { workspaceId, actorUserId } = props

    await this.writeWindow({ workspaceId, supportAccessUntil: null })

    await this.invalidateCacheTags([`workspaces:${workspaceId}`])

    await this.auditAndLog({
      action: "support_access_disabled",
      detail: `disabled platform support access for workspace ${workspaceId}`,
      userId: actorUserId,
      workspaceId,
    })
  }

  /**
   * Sweeps every workspace whose `supportAccessUntil` window has passed and
   * clears it back to null. Access is already gated by comparing
   * `supportAccessUntil > now()` on every read (`isSupportAccessEnabled`),
   * so clearing the timestamp itself changes nothing that is authorized; it
   * also turns off the connect links support sessions issued in that window.
   * No audit record: the window already ended on its own.
   */
  async clearExpired(): Promise<number> {
    const now = new Date()
    const expiredWindow = and(
      isNotNull(workspaceModel.supportAccessUntil),
      lt(workspaceModel.supportAccessUntil, now),
    )
    let cleared = 0
    // One workspace per transaction, in bounded batches: a backlog after a
    // long worker outage never holds many workspace and link locks at once.
    for (;;) {
      const batch = await db
        .select({ id: workspaceModel.id })
        .from(workspaceModel)
        .where(expiredWindow)
        .limit(CLEAR_EXPIRED_BATCH_SIZE)
      for (const { id: workspaceId } of batch) {
        cleared += await db.transaction(async (tx) => {
          const updated = await tx
            .update(workspaceModel)
            .set({ supportAccessUntil: null })
            .where(and(eq(workspaceModel.id, workspaceId), expiredWindow))
            .returning({ id: workspaceModel.id })
          if (updated.length === 0) {
            return 0
          }
          // The window ends here, so the links a support session issued in it
          // end with it, in the same transaction (see `writeWindow`).
          await connectLinkBundleRepository.revokeBySupportIssuers(
            { workspaceId },
            tx,
          )
          return 1
        })
      }
      if (batch.length < CLEAR_EXPIRED_BATCH_SIZE) {
        return cleared
      }
    }
  }

  async listWorkspaces(
    input: ListWorkspacesInput,
  ): Promise<WorkspaceSupportAccessList> {
    const { keyword } = input
    const pagination = getPaginationWithDefaults(input)

    const keywordFilter = keyword
      ? or(
          ilike(workspaceModel.name, likeContains(keyword)),
          ilike(userModel.email, likeContains(keyword)),
          ilike(workspaceModel.id, likeContains(keyword)),
        )
      : undefined

    const [data, [{ count }]] = await Promise.all([
      db
        .select({
          id: workspaceModel.id,
          name: workspaceModel.name,
          ownerId: workspaceModel.ownerId,
          ownerName: userModel.name,
          ownerEmail: userModel.email,
          tenantId: workspaceModel.tenantId,
          tenantName: tenantModel.brandName,
          createdAt: workspaceModel.createdAt,
          supportAccessUntil: workspaceModel.supportAccessUntil,
          scheduledDeletionAt: workspaceModel.scheduledDeletionAt,
          purgeStartedAt: workspaceModel.purgeStartedAt,
        })
        .from(workspaceModel)
        .innerJoin(userModel, eq(workspaceModel.ownerId, userModel.id))
        .innerJoin(tenantModel, eq(workspaceModel.tenantId, tenantModel.id))
        .where(keywordFilter)
        .orderBy(
          sql`(${workspaceModel.supportAccessUntil} > now()) DESC NULLS LAST`,
          desc(workspaceModel.createdAt),
        )
        .limit(pagination.limit)
        .offset(pagination.offset),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(workspaceModel)
        .innerJoin(userModel, eq(workspaceModel.ownerId, userModel.id))
        .where(keywordFilter),
    ])

    return {
      data,
      pageCount: Math.ceil(count / pagination.limit),
    }
  }
}

export const workspaceSupportAccessService = new WorkspaceSupportAccessService()
