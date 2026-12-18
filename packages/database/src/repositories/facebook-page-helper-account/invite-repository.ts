import { and, asc, type DatabaseClient, db, eq, gt, isNull } from "../../client"
import { facebookPageHelperInviteModel } from "../../schema"
import type { FacebookPageHelperInviteModel } from "../../types"

const usable = (now: Date) =>
  and(
    isNull(facebookPageHelperInviteModel.usedAt),
    isNull(facebookPageHelperInviteModel.revokedAt),
    gt(facebookPageHelperInviteModel.expiresAt, now),
  )

export const facebookPageHelperInviteRepository = {
  async create(
    input: {
      id: string
      workspaceId: string
      inboxId: string
      tokenHash: string
      expiresAt: Date
    },
    tx: DatabaseClient = db,
  ): Promise<FacebookPageHelperInviteModel> {
    const [row] = await tx
      .insert(facebookPageHelperInviteModel)
      .values(input)
      .returning()
    if (!row) {
      throw new Error("Failed to create FacebookPageHelperInvite")
    }
    return row
  },

  /** The page's invites that can still be used, oldest first. */
  async listUsable(
    input: { workspaceId: string; inboxId: string; now: Date },
    tx: DatabaseClient = db,
  ): Promise<FacebookPageHelperInviteModel[]> {
    return await tx
      .select()
      .from(facebookPageHelperInviteModel)
      .where(
        and(
          eq(facebookPageHelperInviteModel.workspaceId, input.workspaceId),
          eq(facebookPageHelperInviteModel.inboxId, input.inboxId),
          usable(input.now),
        ),
      )
      .orderBy(asc(facebookPageHelperInviteModel.id))
  },

  /** A still-usable invite by its token hash, or null. */
  async findUsableByTokenHash(
    input: { tokenHash: string; now: Date },
    tx: DatabaseClient = db,
  ): Promise<FacebookPageHelperInviteModel | null> {
    const [row] = await tx
      .select()
      .from(facebookPageHelperInviteModel)
      .where(
        and(
          eq(facebookPageHelperInviteModel.tokenHash, input.tokenHash),
          usable(input.now),
        ),
      )
      .limit(1)
    return row ?? null
  },

  /** A still-usable invite by id, or null. */
  async findUsableById(
    input: { id: string; now: Date },
    tx: DatabaseClient = db,
  ): Promise<FacebookPageHelperInviteModel | null> {
    const [row] = await tx
      .select()
      .from(facebookPageHelperInviteModel)
      .where(
        and(eq(facebookPageHelperInviteModel.id, input.id), usable(input.now)),
      )
      .limit(1)
    return row ?? null
  },

  /**
   * Spends the invite: one conditional `UPDATE`, so of two logins racing on
   * the same link only one gets a row back.
   */
  async consume(
    input: { id: string; facebookUserId: string; now: Date },
    tx: DatabaseClient = db,
  ): Promise<FacebookPageHelperInviteModel | null> {
    const [row] = await tx
      .update(facebookPageHelperInviteModel)
      .set({ usedAt: input.now, usedByFacebookUserId: input.facebookUserId })
      .where(
        and(eq(facebookPageHelperInviteModel.id, input.id), usable(input.now)),
      )
      .returning()
    return row ?? null
  },

  async revoke(
    input: { workspaceId: string; inboxId: string; id: string; now: Date },
    tx: DatabaseClient = db,
  ): Promise<FacebookPageHelperInviteModel | null> {
    const [row] = await tx
      .update(facebookPageHelperInviteModel)
      .set({ revokedAt: input.now })
      .where(
        and(
          eq(facebookPageHelperInviteModel.id, input.id),
          eq(facebookPageHelperInviteModel.workspaceId, input.workspaceId),
          eq(facebookPageHelperInviteModel.inboxId, input.inboxId),
          usable(input.now),
        ),
      )
      .returning()
    return row ?? null
  },
}
