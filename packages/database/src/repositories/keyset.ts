import type { PgColumn } from "drizzle-orm/pg-core"
import { and, eq, gt, gte, lt, lte, or, type SQL, sql } from "../client"

/** A keyset position: the lists order by `(occurredAt, id)`. */
export type KeysetCursor = { occurredAt: Date; id: string }

/**
 * A public id (`mc_<id>`, `ac_<id>`, `ga_<id>`) in the `C` collation: the order
 * a merge of the stores' pages uses for ties, the same in SQL and in code.
 */
export const publicIdC = (id: SQL | PgColumn): SQL => sql`(${id}) COLLATE "C"`

/**
 * The rows after `after` as a filter. The redundant `occurredAt <=` (`>=`
 * oldest first) conjunct is what puts the cursor time in the index condition:
 * the `OR` alone is only a filter, so page N would re-read every earlier page.
 * `idAfter` compares the tie-break id (`<` newest first, `>` oldest first).
 */
export const afterKeyset = (input: {
  occurredAt: PgColumn
  after: KeysetCursor
  idAfter: SQL
  direction: "newestFirst" | "oldestFirst"
}): SQL | undefined => {
  const [bound, past] =
    input.direction === "newestFirst" ? [lte, lt] : [gte, gt]
  const { occurredAt, after } = input
  return and(
    bound(occurredAt, after.occurredAt),
    or(
      past(occurredAt, after.occurredAt),
      and(eq(occurredAt, after.occurredAt), input.idAfter),
    ),
  )
}
