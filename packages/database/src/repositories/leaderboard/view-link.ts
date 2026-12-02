import {
  type DatabaseClient,
  db,
  isUniqueViolationError,
  sql,
} from "../../client"
import { leaderboardViewLinkModel } from "../../schema"

const CODE_CONSTRAINT = "LeaderboardViewLink_code_key"

export type LeaderboardViewLinkUpsertInput = {
  leaderboardId: string
  contactInboxId: string
  contactId: string
  workspaceId: string
  /** Used only when the row is new; an existing row keeps its code. */
  code: string
  expiresAt: Date
}

export const leaderboardViewLinkRepository = {
  /**
   * Creates the (leaderboard, contact inbox) link, or pushes the existing
   * one's expiry forward. Returns the code the row ends up with — the new one
   * on insert, the stored one otherwise — so every send reuses one link.
   * `null` when the new code collided with another row's code (caller retries).
   */
  async upsert(
    input: LeaderboardViewLinkUpsertInput,
    tx: DatabaseClient = db,
  ): Promise<string | null> {
    try {
      const rows = await tx
        .insert(leaderboardViewLinkModel)
        .values({
          leaderboardId: input.leaderboardId,
          contactInboxId: input.contactInboxId,
          contactId: input.contactId,
          workspaceId: input.workspaceId,
          code: input.code,
          expiresAt: input.expiresAt,
        })
        .onConflictDoUpdate({
          target: [
            leaderboardViewLinkModel.leaderboardId,
            leaderboardViewLinkModel.contactInboxId,
          ],
          set: {
            expiresAt: sql`excluded."expiresAt"`,
            contactId: sql`excluded."contactId"`,
          },
        })
        .returning({ code: leaderboardViewLinkModel.code })
      return rows[0]?.code ?? null
    } catch (error) {
      if (isUniqueViolationError(error, CODE_CONSTRAINT)) {
        return null
      }
      throw error
    }
  },

  async findByCode(code: string, tx: DatabaseClient = db) {
    return (
      (await tx.query.leaderboardViewLinkModel.findFirst({
        where: { code },
      })) ?? null
    )
  },
}
