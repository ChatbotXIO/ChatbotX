import { db } from "@chatbotx.io/database/client"
import { userRepository } from "@chatbotx.io/database/repositories"
import { workspaceRepository } from "@chatbotx.io/database/repositories/workspace"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { tenantService } from "../enterprise/tenant/service"
import {
  ChatbotXException,
  conflictException,
  notFoundException,
  workspaceDeletionStartedException,
} from "../errors"
import { isSuperAdmin } from "../user/utils"
import { workspaceService } from "../workspace/service"

type WorkspaceRemovalInput = { actorId: string; workspaceId: string }

export type WorkspaceRemovalSchedule = Pick<
  WorkspaceModel,
  "id" | "scheduledDeletionAt"
>

const workspaceNotFound = () => notFoundException("Workspace not found")

/**
 * Deletes a workspace on behalf of someone who is not its own admin. Each entry
 * point authorizes the actor before it reads the workspace; the deletion itself
 * is the one in `workspaceService`, with its grace period.
 */
export class WorkspaceRemovalService {
  async scheduleAsPlatformAdmin(
    input: WorkspaceRemovalInput,
  ): Promise<WorkspaceRemovalSchedule> {
    await this.findForPlatformAdmin(input)
    return await this.schedule(input)
  }

  async cancelAsPlatformAdmin(input: WorkspaceRemovalInput): Promise<void> {
    await this.cancel(input.actorId, await this.findForPlatformAdmin(input))
  }

  async scheduleAsReseller(
    input: WorkspaceRemovalInput,
  ): Promise<WorkspaceRemovalSchedule> {
    await this.findForReseller(input)
    return await this.schedule(input)
  }

  async cancelAsReseller(input: WorkspaceRemovalInput): Promise<void> {
    await this.cancel(input.actorId, await this.findForReseller(input))
  }

  private async findForPlatformAdmin({
    actorId,
    workspaceId,
  }: WorkspaceRemovalInput): Promise<WorkspaceModel> {
    if (!(await isSuperAdmin({ id: actorId }))) {
      throw new ChatbotXException(
        "Only a platform administrator can delete this workspace",
        "forbidden",
        403,
      )
    }
    const workspace = await workspaceService.findForAuth({ id: workspaceId })
    if (!workspace) {
      throw workspaceNotFound()
    }
    return workspace
  }

  private async findForReseller({
    actorId,
    workspaceId,
  }: WorkspaceRemovalInput): Promise<WorkspaceModel> {
    const tenant = await tenantService.findByOwner(actorId)
    if (!tenant) {
      throw new ChatbotXException(
        "Only a reseller can delete this workspace",
        "forbidden",
        403,
      )
    }
    const workspace = await workspaceService.findForAuth({ id: workspaceId })
    if (
      !workspace ||
      (workspace.tenantId !== tenant.id && workspace.ownerId !== actorId)
    ) {
      throw workspaceNotFound()
    }
    return workspace
  }

  /**
   * An already scheduled workspace keeps its deadline and its requester. The
   * check runs under the row lock, so two people scheduling at once cannot push
   * the deadline back.
   */
  private async schedule({
    actorId,
    workspaceId,
  }: WorkspaceRemovalInput): Promise<WorkspaceRemovalSchedule> {
    const { created, workspace } = await db.transaction(async (tx) => {
      const current = await workspaceRepository.findByIdForUpdate(
        { id: workspaceId },
        tx,
      )
      if (!current) {
        throw workspaceNotFound()
      }
      if (current.purgeStartedAt) {
        throw workspaceDeletionStartedException()
      }
      if (current.scheduledDeletionAt) {
        return { created: false, workspace: current }
      }
      return {
        created: true,
        workspace: await workspaceService.scheduleDeletion({
          actorId,
          id: workspaceId,
          tx,
        }),
      }
    })
    if (created) {
      await workspaceService.finalizeScheduledDeletion({
        actorId,
        id: workspaceId,
      })
    }
    return {
      id: workspace.id,
      scheduledDeletionAt: workspace.scheduledDeletionAt,
    }
  }

  /**
   * The owner is locked before the workspace, the order account deletion takes
   * them in, so neither an account deletion nor a second undo can land between
   * the checks and the write.
   */
  private async cancel(
    actorId: string,
    { id, ownerId, scheduledDeletionAt }: WorkspaceModel,
  ): Promise<void> {
    if (!scheduledDeletionAt) {
      return
    }
    const cancelled = await db.transaction(async (tx) => {
      const owner = await userRepository.findForAccountDeletion(ownerId, tx)
      if (owner?.deletionRequestedAt || owner?.scheduledDeletionAt) {
        throw conflictException(
          "The owner of this workspace has a pending account deletion",
          "workspaceOwnerDeletionPending",
        )
      }
      const current = await workspaceRepository.findByIdForUpdate({ id }, tx)
      if (!current) {
        throw workspaceNotFound()
      }
      if (!current.scheduledDeletionAt) {
        return false
      }
      await workspaceService.cancelDeletion({ id, tx })
      return true
    })
    if (cancelled) {
      await workspaceService.finalizeCancelledDeletion({ actorId, id })
    }
  }
}

export const workspaceRemovalService = new WorkspaceRemovalService()
