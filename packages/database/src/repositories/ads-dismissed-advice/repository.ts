import { and, asc, type DatabaseClient, db, eq } from "../../client"
import { adsDismissedAdviceModel } from "../../schema"
import type { AdsDismissedAdviceModel } from "../../types"
import { workspaceRepository } from "../workspace/repository"

export type DismissedAdviceKey = {
  workspaceId: string
  network: string
  level: string
  objectKey: string
  adviceKey: string
}

export const adsDismissedAdviceRepository = {
  /**
   * Hides one piece of advice for one object. Hiding it again changes nothing
   * (the row and its first author stay). False when the workspace is being
   * purged: it takes no new rows.
   */
  async dismiss(
    input: DismissedAdviceKey & { dismissedByUserId: string | null },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    return await tx.transaction(async (client) => {
      if (
        !(await workspaceRepository.lockWorkspaceForChildWrite(
          { workspaceId: input.workspaceId },
          client,
        ))
      ) {
        return false
      }
      await client
        .insert(adsDismissedAdviceModel)
        .values(input)
        .onConflictDoNothing()
      return true
    })
  },

  /** Shows the advice again; nothing happens when it was not hidden. */
  async restore(
    input: DismissedAdviceKey,
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .delete(adsDismissedAdviceModel)
      .where(
        and(
          eq(adsDismissedAdviceModel.workspaceId, input.workspaceId),
          eq(adsDismissedAdviceModel.network, input.network),
          eq(adsDismissedAdviceModel.level, input.level),
          eq(adsDismissedAdviceModel.objectKey, input.objectKey),
          eq(adsDismissedAdviceModel.adviceKey, input.adviceKey),
        ),
      )
  },

  /** Every hidden piece of advice of the workspace, oldest first. */
  async list(
    input: { workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<AdsDismissedAdviceModel[]> {
    return await tx
      .select()
      .from(adsDismissedAdviceModel)
      .where(eq(adsDismissedAdviceModel.workspaceId, input.workspaceId))
      .orderBy(asc(adsDismissedAdviceModel.id))
  },
}
