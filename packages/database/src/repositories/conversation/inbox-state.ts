import { type DatabaseClient, db, type SQL, sql } from "../../client"

/**
 * SQL value for `Conversation.inboxStateChangedAt` in an `UPDATE ... SET`:
 * the column advanced to the statement's wall-clock time, never backwards
 * (`GREATEST`, so a slower transaction committing later cannot move it back),
 * and only when `changed` holds for the row's value BEFORE the update.
 * Without `changed` the caller's own guard already proves the state changes
 * (a claim of an unassigned conversation). The column records an inbox state
 * change (archive, unarchive, assignee), never a message: it is not written
 * per message.
 */
export const stampInboxStateChangedSql = (changed?: SQL): SQL => {
  const advanced = sql`GREATEST("inboxStateChangedAt", clock_timestamp())`
  return changed
    ? sql`CASE WHEN ${changed} THEN ${advanced} ELSE "inboxStateChangedAt" END`
    : advanced
}

/**
 * Unassigns every conversation of the given inbox teams and stamps the state
 * change, in the caller's transaction. Inbox-team deletion runs this before the
 * delete instead of relying on `ON DELETE SET NULL`, which would clear the
 * team without stamping `inboxStateChangedAt`. One statement: it uses the
 * `(workspaceId, assignedInboxTeamId, ...)` partial index, and holds its row
 * locks until the caller commits, exactly as the foreign-key action did.
 */
export async function unassignInboxTeams(
  params: { workspaceId: string; inboxTeamIds: string[] },
  tx: DatabaseClient = db,
): Promise<number> {
  if (params.inboxTeamIds.length === 0) {
    return 0
  }
  // No RETURNING: a team can hold millions of conversations, and the count
  // comes from the command tag without loading a row.
  const result = await tx.execute<Record<string, unknown>>(sql`
    UPDATE "Conversation"
    SET "assignedInboxTeamId" = NULL,
        "inboxStateChangedAt" = ${stampInboxStateChangedSql()}
    WHERE "workspaceId" = ${params.workspaceId}
      AND "assignedInboxTeamId" = ANY(${sql.param(params.inboxTeamIds)}::bigint[])
  `)
  return Number(result.rowCount ?? 0)
}
