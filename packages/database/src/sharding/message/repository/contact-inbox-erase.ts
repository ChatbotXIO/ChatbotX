import { and, desc, eq, sql } from "drizzle-orm"
import type { PaginationCursor } from "../../../repositories/message/message-repository"
import { liftDecompressionLimit } from "../../../timescale"
import type { MessageShardDatabaseClient } from "../client"
import { attachmentModel, messageModel } from "../shard-schema"
import { attachmentsOfMessagesWhere } from "./attachment-scope"
import { wasIntelligenceSource } from "./source-change"
import type { ReadableShardScan } from "./timeline-reader/conversation-floor-plan"
import {
  createdAtExactSql,
  keysetAfter,
  planWindows,
  type TimeWindow,
  windowBounds,
} from "./timeline-reader/window-queries"

// Rows named and deleted per statement.
const ERASE_BATCH_SIZE = 200
// Tuples one batch transaction may decompress (TimescaleDB's default cap is 100k).
const ERASE_DECOMPRESSION_CAP = 1_000_000

/** The next rows of a contact inbox inside one window, newest first, after the cursor. */
const nextRows = (
  client: MessageShardDatabaseClient,
  window: TimeWindow,
  query: {
    contactInboxId: string
    cursor: PaginationCursor | undefined
    workspaceId: string
  },
) =>
  client
    .select({
      conversationId: messageModel.conversationId,
      createdAt: messageModel.createdAt,
      createdAtText: createdAtExactSql,
      id: messageModel.id,
    })
    .from(messageModel)
    .where(
      and(
        eq(messageModel.workspaceId, query.workspaceId),
        eq(messageModel.contactInboxId, query.contactInboxId),
        keysetAfter(query.cursor),
        ...windowBounds(window),
      ),
    )
    .orderBy(desc(messageModel.createdAt), desc(messageModel.id))
    .limit(ERASE_BATCH_SIZE)

type NamedRow = Awaited<ReturnType<typeof nextRows>>[number]

/**
 * One batch, inside its transaction: the attachments of the rows, then the
 * rows. A row that is gone by then (a concurrent delete) is fine.
 */
const eraseNamedRows = async (
  tx: Parameters<Parameters<MessageShardDatabaseClient["transaction"]>[0]>[0],
  rows: NamedRow[],
  params: { contactInboxId: string; workspaceId: string },
) => {
  const { contactInboxId, workspaceId } = params
  await liftDecompressionLimit(tx, ERASE_DECOMPRESSION_CAP)
  const attachmentsWhere = attachmentsOfMessagesWhere(
    rows.map((row) => ({ ...row, workspaceId })),
  )
  const attachments = await tx
    .select({
      originPath: attachmentModel.originPath,
      thumbnailPath: attachmentModel.thumbnailPath,
    })
    .from(attachmentModel)
    .where(attachmentsWhere)
  await tx.delete(attachmentModel).where(attachmentsWhere)
  // Exact times (text), not the JS dates: a database-stamped row keeps
  // microseconds the Date drops. The rows come newest first. Naming the
  // conversations the rows were read in lets the delete decompress only those
  // compression segments.
  const newest = (rows[0] as NamedRow).createdAtText
  const oldest = (rows.at(-1) as NamedRow).createdAtText
  const named = and(
    eq(messageModel.workspaceId, workspaceId),
    eq(messageModel.contactInboxId, contactInboxId),
    sql`${messageModel.conversationId} = ANY(${sql.param([...new Set(rows.map((row) => row.conversationId))])}::bigint[])`,
    sql`${messageModel.id} = ANY(${sql.param(rows.map((row) => row.id))}::bigint[])`,
    sql`${messageModel.createdAt} BETWEEN ${oldest}::timestamptz AND ${newest}::timestamptz`,
  )
  const deleted = await tx.delete(messageModel).where(named).returning({
    conversationId: messageModel.conversationId,
    eligible: wasIntelligenceSource,
  })
  return { attachments, deleted }
}

/**
 * Removes every row of a contact inbox from one database, with the paths of the
 * attachment files that went with them. The predicate is the workspace and the
 * contact inbox only: no conversation list can hide a row from a delete (the
 * scan's floor decides where history starts). Window by window (newest first,
 * the oldest window open to the beginning of time unless a floor bounds it) and
 * in batches that continue after the previous batch's last row, so no statement
 * spans more than one window's chunks or one batch's rows and no row is read
 * twice. A window with no row writes nothing. The decompression cap is raised
 * to a finite number, never removed.
 */
export const eraseContactInboxFromShard = async (
  client: MessageShardDatabaseClient,
  scan: ReadableShardScan,
  params: { contactInboxId: string; workspaceId: string },
) => {
  const changed = new Set<string>()
  const attachmentPaths: string[] = []
  for (const window of planWindows({
    anchor: new Date(),
    lowerLimit: scan.lowerLimit,
  })) {
    let cursor: PaginationCursor | undefined
    for (;;) {
      const rows = await nextRows(client, window, { ...params, cursor })
      const last = rows.at(-1)
      if (!last) {
        break
      }
      cursor = {
        createdAt: last.createdAt,
        createdAtText: last.createdAtText,
        id: last.id,
      }
      const { attachments, deleted } = await client.transaction((tx) =>
        eraseNamedRows(tx, rows, params),
      )
      for (const row of deleted) {
        if (row.eligible) {
          changed.add(row.conversationId)
        }
      }
      for (const attachment of attachments) {
        attachmentPaths.push(
          ...[attachment.originPath, attachment.thumbnailPath].filter(
            (path): path is string => Boolean(path),
          ),
        )
      }
    }
  }
  return { attachmentPaths, changed }
}
