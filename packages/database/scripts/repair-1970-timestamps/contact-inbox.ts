import { type Name, type SQL, sql } from "drizzle-orm"
import type { SqlExecutor } from "../../src/timescale"

const REPAIR_BEFORE = "1971-01-01T00:00:00Z"
/** A repaired value must land in this band: from here to one day from now. */
const SANE_FROM = "2015-01-01T00:00:00Z"

const REPAIRED_COLUMNS = [
  "firstInteractionAt",
  "threadControlUpdatedAt",
] as const

export type RepairContactInboxResult = Record<
  (typeof REPAIRED_COLUMNS)[number],
  number
>

/** Rows of the given contact inboxes, of one column, that are before 1971 and whose value ×1000 lands in the sane band. */
const repairableWhere = (column: SQL | Name, ids: string[]): SQL => sql`
  id = ANY(${sql.param(ids)}::bigint[])
  AND ${column} < ${REPAIR_BEFORE}::timestamptz
  AND extract(epoch FROM ${column}) * 1000 BETWEEN
    extract(epoch FROM ${SANE_FROM}::timestamptz)
    AND extract(epoch FROM now() + interval '1 day')`

/**
 * `ContactInbox.threadControlUpdatedAt` and `firstInteractionAt` took the same
 * seconds-read-as-ms timestamp as the routing messages (`firstInteractionAt`
 * only when it was null, and it never self-heals), so their epoch is 1000 times
 * too small. One guarded UPDATE per column multiplies it back, and only where
 * the value is before 1971 and the result is in the sane band; after it the row
 * no longer matches, so a re-run is a no-op. The last three digits of the Unix
 * second were lost by the old writer, so the value can be early by up to 999 s.
 * `lastMessageAt` heals with the next message and is left alone. A null column
 * never matches. Under READ COMMITTED the WHERE is evaluated again on the row's
 * latest version, so a routing event that moved a value on keeps it. Main
 * database only. Only the contact inboxes in `contactInboxIds` (those of the
 * 1970 thread-control messages) are looked at, by primary key: neither column is
 * indexed, so an unbounded scan would read the whole table. Returns the rows
 * repaired per column (rows that match, in a dry run).
 */
export const repairContactInboxTimestamps = async (
  client: SqlExecutor,
  contactInboxIds: string[],
  options: { abortSignal?: AbortSignal; dryRun: boolean },
): Promise<RepairContactInboxResult> => {
  const result: RepairContactInboxResult = {
    firstInteractionAt: 0,
    threadControlUpdatedAt: 0,
  }
  if (contactInboxIds.length === 0) {
    return result
  }
  for (const name of REPAIRED_COLUMNS) {
    if (options.abortSignal?.aborted) {
      throw new Error("Stopped by a signal during the ContactInbox repair.")
    }
    const column = sql.identifier(name)
    const where = repairableWhere(column, contactInboxIds)
    if (options.dryRun) {
      const counted = await client.execute<{ count: string }>(
        sql`SELECT COUNT(*)::text AS count FROM "ContactInbox" WHERE ${where}`,
      )
      result[name] = Number(counted.rows[0]?.count ?? 0)
      continue
    }
    const outcome = await client.execute<Record<string, unknown>>(sql`
      UPDATE "ContactInbox"
      SET ${column} = to_timestamp(extract(epoch FROM ${column}) * 1000)
      WHERE ${where}`)
    result[name] = outcome.rowCount ?? 0
  }
  return result
}
