import { sql } from "drizzle-orm"
import {
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import type {
  TemporaryFileErrorCode,
  TemporaryFilePurpose,
  TemporaryFileStatus,
} from "../partials/temporary-file"
import {
  temporaryFilePurposes,
  temporaryFileStatuses,
} from "../partials/temporary-file"
import { userModel } from "./auth-user"
import { inboxModel } from "./inbox"
import { workspaceModel } from "./workspace"

export const temporaryFilePurpose = pgEnum(
  "TemporaryFilePurpose",
  temporaryFilePurposes.options as [string, ...string[]],
)

export const temporaryFileStatus = pgEnum(
  "TemporaryFileStatus",
  temporaryFileStatuses.options as [string, ...string[]],
)

// A file a user stages in object storage so a worker can deliver it to a
// destination that takes a file (`purpose` names the destination; see
// `TemporaryFileDestinations` in the business layer). The browser PUTs it to
// storage with a presigned URL, a worker streams it on. Every status change is a
// compare-and-set on `(id, status, revision)`, so concurrent completes, claims
// and sweeps cannot both win. Each sweep reads one deadline column in order
// (`nextActionAt`, `storageCleanupAt`, `deleteAfterAt`), set from the purpose's
// policy when the row is written. `inboxId` is set to null when the inbox goes:
// the row must outlive it to keep the storage-cleanup record.
export const temporaryFileModel = pgTable(
  "TemporaryFile",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    inboxId: bigintAsString().references(() => inboxModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    // The member who uploaded it; null for an API token.
    createdByUserId: bigintAsString().references(() => userModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    purpose: temporaryFilePurpose().$type<TemporaryFilePurpose>().notNull(),
    status: temporaryFileStatus()
      .$type<TemporaryFileStatus>()
      .notNull()
      .default("awaitingUpload"),
    // The CAS version. Every transition bumps it.
    revision: integer().notNull().default(0),
    // Part of the queue job id; bumped only when recovery re-enqueues a job
    // that never ran, so a retry (same job) never changes it.
    enqueueGeneration: integer().notNull().default(0),
    // The claim's expiry while `processing`.
    leaseExpiresAt: timestamp(timestampConfig),
    // When the next workflow action is due: the upload's expiry, a lost job's
    // recovery, an expired lease's reconcile. Null once nothing is due.
    nextActionAt: timestamp(timestampConfig),
    errorCode: text().$type<TemporaryFileErrorCode>(),
    // Set when the file reaches `succeeded`, `failed` or `expired`.
    finishedAt: timestamp(timestampConfig),
    // Derived on the server from authorized ids, never from the client.
    storagePath: text().notNull(),
    // Set when the upload is verified; the worker reads the object `IfMatch` it.
    storageETag: text(),
    originalFileName: text().notNull(),
    mimeType: text().notNull(),
    sizeBytes: bigintAsString().notNull(),
    // When `headObject` confirmed the object and its declared size.
    verifiedAt: timestamp(timestampConfig),
    // When the presigned PUT stops working.
    presignExpiresAt: timestamp(timestampConfig).notNull(),
    // `presignExpiresAt` plus the purpose's late-PUT guard: a storage delete
    // that starts after it is final.
    storageFinalizeAfter: timestamp(timestampConfig).notNull(),
    // When the object is next deleted; null once it is known gone or not yet due.
    storageCleanupAt: timestamp(timestampConfig),
    // Set only by a delete that ran after `storageFinalizeAfter`; an earlier
    // delete leaves it null so the sweep deletes again.
    storageDeletedAt: timestamp(timestampConfig),
    // When the row may be deleted (once its storage is clean). Null keeps it: a
    // file that is still at the destination, or an unknown outcome.
    deleteAfterAt: timestamp(timestampConfig),
    // The destination's namespace (for Meta, the number's id) and the name it
    // knows the file by: together unique per workspace and purpose, and what
    // matches the destination's own listing back to this row.
    destinationScopeKey: text(),
    destinationName: text(),
    // The destination's id for the delivered file.
    externalId: text(),
    // Only what one destination needs (a versioned schema owned by the destination, e.g. Meta's `knowledge-file-metadata.ts`).
    metadata: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  },
  (table) => [
    check("TemporaryFile_sizeBytes_check", sql`${table.sizeBytes} >= 0`),
    check("TemporaryFile_revision_check", sql`${table.revision} >= 0`),
    check(
      "TemporaryFile_enqueueGeneration_check",
      sql`${table.enqueueGeneration} >= 0`,
    ),
    check(
      "TemporaryFile_destination_pair_check",
      sql`(${table.destinationScopeKey} IS NULL) = (${table.destinationName} IS NULL)`,
    ),
    // Workspace purge batches, and the unfinished-file counts' workspace filter.
    index("TemporaryFile_workspaceId_id_idx").on(table.workspaceId, table.id),
    // The inbox's file list (newest first), and the inbox foreign key's scan.
    index("TemporaryFile_inboxId_purpose_createdAt_id_idx").on(
      table.inboxId,
      table.purpose,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    // The admission count of unfinished files per workspace and purpose.
    index("TemporaryFile_unfinished_workspaceId_purpose_idx")
      .on(table.workspaceId, table.purpose)
      .where(
        sql`${table.status} IN ('awaitingUpload', 'queued', 'processing')`,
      ),
    // The lookup of a file by the destination's id.
    index("TemporaryFile_workspaceId_purpose_externalId_idx")
      .on(table.workspaceId, table.purpose, table.externalId)
      .where(sql`${table.externalId} IS NOT NULL`),
    // Finished rows whose inbox is gone and that have no deadline yet.
    index("TemporaryFile_orphaned_id_idx")
      .on(table.id)
      .where(sql`${table.inboxId} IS NULL AND ${table.deleteAfterAt} IS NULL`),
    index("TemporaryFile_createdByUserId_idx")
      .on(table.createdByUserId)
      .where(sql`${table.createdByUserId} IS NOT NULL`),
    // The sweeps each read one deadline in order, so a page is read and
    // stopped, never sorted.
    index("TemporaryFile_nextActionAt_id_idx")
      .on(table.nextActionAt, table.id)
      .where(sql`${table.nextActionAt} IS NOT NULL`),
    index("TemporaryFile_storageCleanupAt_id_idx")
      .on(table.storageCleanupAt, table.id)
      .where(
        sql`${table.storageDeletedAt} IS NULL AND ${table.storageCleanupAt} IS NOT NULL`,
      ),
    index("TemporaryFile_deleteAfterAt_id_idx")
      .on(table.deleteAfterAt, table.id)
      .where(
        sql`${table.storageDeletedAt} IS NOT NULL AND ${table.deleteAfterAt} IS NOT NULL`,
      ),
    uniqueIndex("TemporaryFile_destination_name_key")
      .on(
        table.workspaceId,
        table.purpose,
        table.destinationScopeKey,
        table.destinationName,
      )
      .where(
        sql`${table.destinationScopeKey} IS NOT NULL AND ${table.destinationName} IS NOT NULL`,
      ),
    uniqueIndex("TemporaryFile_storagePath_key").on(table.storagePath),
  ],
)
