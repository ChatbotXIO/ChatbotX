import { sql } from "drizzle-orm"
import {
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  type ExportFailureReason,
  type FileStatus,
  fileContextTypes,
  fileStatuses,
} from "../partials"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { userModel } from "./auth-user"
import { workspaceModel } from "./workspace"

export type FileMeta = {
  totalRecords?: number
  /** Export-generic: what the export holds (e.g. `comments`, `phones`, `emails`). */
  kind?: string
  /** Export-generic: the ids of the records the export was started from. */
  sourceIds?: string[]
  /** Export-generic: an estimate of the rows the export will hold; never exact. */
  expectedRecords?: number
  /** Export-generic: the export stopped at a safety ceiling and is incomplete. */
  truncated?: boolean
  /**
   * Export-generic: the file holds contact data the requester was allowed to
   * see (a snapshot taken at the start); its link is only issued to a caller
   * who may still see it.
   */
  containsContactData?: boolean
  /**
   * Export-generic: ISO time of the last sign of life of the running job (its
   * pickup, then each progress save). A pending file that started reads as dead
   * once its heartbeat is older than the start lock's TTL; one that never
   * started, once it is older than the export's maximum queue wait, counted from
   * its creation.
   */
  heartbeatAt?: string
  /**
   * Channel post comment exports given options: what the file selects, kept
   * with the file so the job, the lock key and a status read agree. Absent on
   * an export started without options (and on every file written before).
   */
  exportOptions?: {
    columns: string[]
    dedupe: string
    /** The header row as written (translated or the keys). */
    headerRow: string[]
    headerStyle: string
    locale?: string
    /** Digest of the selection; the suffix of the export's start lock key. */
    lockDigest: string
    tagIds: string[]
  }
  /** Export-generic: why the export failed. */
  failureReason?: ExportFailureReason
}

export const fileContextType = pgEnum(
  "fileContextType",
  fileContextTypes.options as [string, ...string[]],
)

export const fileStatus = pgEnum(
  "fileStatus",
  fileStatuses.options as [FileStatus, ...FileStatus[]],
)

export const fileModel = pgTable(
  "File",
  {
    ...sharedColumns,
    workspaceId: bigintAsString().references(() => workspaceModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    }),
    userId: bigintAsString().references(() => userModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    contextType: fileContextType().notNull(),
    subType: text(),
    path: text().notNull(),
    fileName: text().notNull(),
    mimeType: text().notNull(),
    fileSize: bigintAsString(),
    status: fileStatus().notNull().default("pending"),
    meta: jsonb().$type<FileMeta>(),
    uploadedAt: timestamp(timestampConfig),
  },
  (table) => [
    uniqueIndex("File_path_key").on(table.path),
    index("File_workspaceId_contextType_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
      table.contextType.asc().nullsLast(),
    ),
    index("File_workspaceId_subType_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
      table.subType.asc().nullsLast(),
    ),
    // The daily export retention sweep reads only export rows by age; the
    // table also holds every generic upload, so it is never scanned whole.
    index("File_export_createdAt_idx")
      .on(table.createdAt)
      .where(sql`${table.contextType} = 'export'`),
    index("File_userId_idx")
      .on(table.userId)
      .where(sql`${table.userId} IS NOT NULL`),
  ],
)
