import { type DatabaseClient, db, isUniqueViolationError, sql } from "../client"
import { shortLinkModel } from "../schema"

/** The tools a short link can point at. */
export type ShortLinkKind = "leaderboard" | "minigame" | "miniApp"

export type ShortLinkTarget = { kind: ShortLinkKind; id: string }

export type ShortLinkUpsertInput = {
  target: ShortLinkTarget
  workspaceId: string
  contactId: string
  /** Required for leaderboard and minigame links; ignored for Mini App links. */
  contactInboxId: string | null
  /** Used only when the row is new; an existing row keeps its code. */
  code: string
  expiresAt: Date
}

const CODE_CONSTRAINT = "ShortLink_pkey"

/** The partial unique index a target's upsert lands on, and its columns. */
const conflictFor = (kind: ShortLinkKind) => {
  switch (kind) {
    case "leaderboard":
      return {
        target: [shortLinkModel.leaderboardId, shortLinkModel.contactInboxId],
        where: sql`${shortLinkModel.leaderboardId} IS NOT NULL`,
      }
    case "minigame":
      return {
        target: [shortLinkModel.minigameId, shortLinkModel.contactInboxId],
        where: sql`${shortLinkModel.minigameId} IS NOT NULL`,
      }
    case "miniApp":
      return {
        target: [shortLinkModel.miniAppId, shortLinkModel.contactId],
        where: sql`${shortLinkModel.miniAppId} IS NOT NULL`,
      }
    default: {
      const exhaustive: never = kind
      throw new Error(`Unhandled short link kind: ${String(exhaustive)}`)
    }
  }
}

const targetColumns = (target: ShortLinkTarget) => ({
  leaderboardId: target.kind === "leaderboard" ? target.id : null,
  minigameId: target.kind === "minigame" ? target.id : null,
  miniAppId: target.kind === "miniApp" ? target.id : null,
})

export const shortLinkRepository = {
  /**
   * Creates the link for (target, contact inbox | contact), or pushes the
   * existing one's expiry forward. Returns the code the row ends up with — the
   * new one on insert, the stored one otherwise — so every send reuses one
   * link. `null` when the new code collided with another row's (caller retries).
   */
  async upsert(
    input: ShortLinkUpsertInput,
    tx: DatabaseClient = db,
  ): Promise<string | null> {
    const conflict = conflictFor(input.target.kind)
    try {
      const rows = await tx
        .insert(shortLinkModel)
        .values({
          code: input.code,
          workspaceId: input.workspaceId,
          contactId: input.contactId,
          contactInboxId:
            input.target.kind === "miniApp" ? null : input.contactInboxId,
          ...targetColumns(input.target),
          expiresAt: input.expiresAt,
        })
        .onConflictDoUpdate({
          target: conflict.target,
          targetWhere: conflict.where,
          set: {
            expiresAt: sql`excluded."expiresAt"`,
            contactId: sql`excluded."contactId"`,
          },
        })
        .returning({ code: shortLinkModel.code })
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
      (await tx.query.shortLinkModel.findFirst({ where: { code } })) ?? null
    )
  },

  /** Whether the target tool exists in the workspace (soft-deleted ones included). */
  async targetExists(
    input: { target: ShortLinkTarget; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const where = { id: input.target.id, workspaceId: input.workspaceId }
    const columns = { id: true } as const
    switch (input.target.kind) {
      case "leaderboard":
        return Boolean(
          await tx.query.leaderboardModel.findFirst({ where, columns }),
        )
      case "minigame":
        return Boolean(
          await tx.query.minigameModel.findFirst({ where, columns }),
        )
      case "miniApp":
        return Boolean(
          await tx.query.miniAppModel.findFirst({ where, columns }),
        )
      default: {
        const exhaustive: never = input.target.kind
        throw new Error(`Unhandled short link kind: ${String(exhaustive)}`)
      }
    }
  },
}
