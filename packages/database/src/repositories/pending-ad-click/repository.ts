import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  gt,
  inArray,
  lt,
  sql,
} from "../../client"
import { contactInboxModel, pendingAdClickModel } from "../../schema"
import type { PendingAdClickModel } from "../../types"

export type PendingAdClickCreateValues = Pick<
  PendingAdClickModel,
  "contactInboxId" | "referral" | "sourceId" | "workspaceId"
>

/** A pending click with the contact inbox it belongs to, read fresh from it. */
export type DuePendingAdClick = Pick<
  PendingAdClickModel,
  | "contactInboxId"
  | "createdAt"
  | "id"
  | "referral"
  | "sourceId"
  | "workspaceId"
> & {
  channel: string
  contactId: string
  /**
   * `createdAt` at full database precision (microseconds), as text. A `Date`
   * holds milliseconds only, so a cursor built from it would skip or repeat
   * rows created within the same millisecond.
   */
  createdAtExact: string
}

/** Keyset cursor over `(createdAt, id)`, from a page's last row. */
export type PendingAdClickCursor = Pick<
  DuePendingAdClick,
  "createdAtExact" | "id"
>

export const pendingAdClickRepository = {
  /** Keeps the first row of a message: a retry or duplicate delivery adds nothing. */
  async insertIgnoreDuplicate(
    values: PendingAdClickCreateValues,
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .insert(pendingAdClickModel)
      .values(values)
      .onConflictDoNothing({
        target: [
          pendingAdClickModel.contactInboxId,
          pendingAdClickModel.sourceId,
        ],
      })
  },

  async deleteBySource(
    input: Pick<PendingAdClickModel, "contactInboxId" | "sourceId">,
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .delete(pendingAdClickModel)
      .where(
        and(
          eq(pendingAdClickModel.contactInboxId, input.contactInboxId),
          eq(pendingAdClickModel.sourceId, input.sourceId),
        ),
      )
  },

  /**
   * One keyset page, ordered by `(createdAt, id)` so the
   * `PendingAdClick_createdAt_id_idx` index serves it, of the rows created in
   * the window (`createdAfter`, `createdBefore`), with the contact and channel
   * of their contact inbox. The inner join also drops a row whose contact inbox
   * is already gone.
   */
  async listDue(
    input: {
      after: PendingAdClickCursor | null
      /** Only rows younger than this: older ones are `deleteExpired`'s. */
      createdAfter: Date
      createdBefore: Date
      limit: number
    },
    tx: DatabaseClient = db,
  ): Promise<DuePendingAdClick[]> {
    return await tx
      .select({
        id: pendingAdClickModel.id,
        workspaceId: pendingAdClickModel.workspaceId,
        contactInboxId: pendingAdClickModel.contactInboxId,
        sourceId: pendingAdClickModel.sourceId,
        referral: pendingAdClickModel.referral,
        createdAt: pendingAdClickModel.createdAt,
        createdAtExact: sql<string>`${pendingAdClickModel.createdAt}::text`,
        contactId: contactInboxModel.contactId,
        channel: contactInboxModel.channel,
      })
      .from(pendingAdClickModel)
      .innerJoin(
        contactInboxModel,
        eq(contactInboxModel.id, pendingAdClickModel.contactInboxId),
      )
      .where(
        and(
          lt(pendingAdClickModel.createdAt, input.createdBefore),
          gt(pendingAdClickModel.createdAt, input.createdAfter),
          input.after
            ? sql`(${pendingAdClickModel.createdAt}, ${pendingAdClickModel.id}) > (${input.after.createdAtExact}::timestamptz, ${input.after.id}::bigint)`
            : undefined,
        ),
      )
      .orderBy(asc(pendingAdClickModel.createdAt), asc(pendingAdClickModel.id))
      .limit(input.limit)
  },

  /**
   * Deletes at most `limit` rows created before `createdBefore`, whatever
   * their workspace, owner or repair outcome; a row another transaction holds
   * is left for the next call. Returns how many it deleted.
   */
  async deleteExpired(
    input: { createdBefore: Date; limit: number },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const expired = tx
      .select({ id: pendingAdClickModel.id })
      .from(pendingAdClickModel)
      .where(lt(pendingAdClickModel.createdAt, input.createdBefore))
      .orderBy(asc(pendingAdClickModel.createdAt), asc(pendingAdClickModel.id))
      .limit(input.limit)
      .for("update", { skipLocked: true })
    const deleted = await tx
      .delete(pendingAdClickModel)
      .where(inArray(pendingAdClickModel.id, expired))
      .returning({ id: pendingAdClickModel.id })
    return deleted.length
  },
}
