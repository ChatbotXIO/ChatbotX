import { type DatabaseClient, db, sql } from "../../client"

/**
 * Advances `Contact.tagsChangedAt` for contacts whose `ContactToTag` rows were
 * just inserted or deleted, so the inbox "updated" filter sees a tag change
 * without touching any `Conversation` row. Every writer of `ContactToTag`
 * calls it with the contact ids its own INSERT / DELETE returned, in the same
 * transaction as that write.
 *
 * One set-based statement however many contacts: the rows are locked first in
 * id order (`FOR NO KEY UPDATE`, which `FOR KEY SHARE` holders do not block) so
 * two batches over overlapping contacts cannot deadlock, then updated in
 * place. `GREATEST` keeps the column monotonic when a slower transaction
 * commits after a faster one. Ids are deduplicated; an empty list does
 * nothing. A batch is as large as the caller's own write: the biggest today is
 * the tag-service bulk chunk (200 contacts) and the CSV import batch.
 */
export async function markContactTagsChanged(
  contactIds: readonly string[],
  tx: DatabaseClient = db,
): Promise<void> {
  const ids = [...new Set(contactIds)]
  if (ids.length === 0) {
    return
  }
  await tx.execute(sql`
    WITH locked AS MATERIALIZED (
      SELECT "id"
      FROM "Contact"
      WHERE "id" = ANY(${sql.param(ids)}::bigint[])
      ORDER BY "id"
      FOR NO KEY UPDATE
    )
    UPDATE "Contact" AS c
    SET "tagsChangedAt" = GREATEST(c."tagsChangedAt", clock_timestamp())
    FROM locked
    WHERE c."id" = locked."id"
  `)
}
