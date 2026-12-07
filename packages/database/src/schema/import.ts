import type { FlowCapability } from "@chatbotx.io/flow-config"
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
  type ContactImportMeta,
  type ConversionEventImportMeta,
  type CouponImportMeta,
  type FlowImportMeta,
  type ImportFormat,
  type ImportResultSummary,
  type ImportStatus,
  type ImportType,
  importFormats,
  importStatuses,
  importTypes,
  type ProductImportMeta,
} from "../partials"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { userModel } from "./auth-user"
import { fileModel } from "./file"
import { inboxModel } from "./inbox"
import { workspaceModel } from "./workspace"

export const importType = pgEnum(
  "importType",
  importTypes.options as [ImportType, ...ImportType[]],
)
export const importFormat = pgEnum(
  "importFormat",
  importFormats.options as [ImportFormat, ...ImportFormat[]],
)
export const importStatus = pgEnum(
  "importStatus",
  importStatuses.options as [ImportStatus, ...ImportStatus[]],
)

export type ImportErrorCapability = FlowCapability

export type ImportErrorSample = {
  capability?: ImportErrorCapability
  code?: string
  path?: string
  reason: string
  row?: number
}

export const importModel = pgTable(
  "Import",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    inboxId: bigintAsString().references(() => inboxModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    }),
    userId: bigintAsString().references(() => userModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    fileId: bigintAsString()
      .notNull()
      .references(() => fileModel.id, {
        onDelete: "restrict",
        onUpdate: "cascade",
      }),
    type: importType().notNull(),
    format: importFormat().notNull(),
    status: importStatus().notNull(),
    meta: jsonb()
      .$type<
        | ContactImportMeta
        | CouponImportMeta
        | ProductImportMeta
        | FlowImportMeta
        | ConversionEventImportMeta
      >()
      .notNull(),
    totalCount: integer().default(0).notNull(),
    processedCount: integer().default(0).notNull(),
    successCount: integer().default(0).notNull(),
    failedCount: integer().default(0).notNull(),
    errorMessage: text(),
    errorSample: jsonb().$type<ImportErrorSample[]>().default([]).notNull(),
    completedAt: timestamp(timestampConfig),
    // Set while a cancel is requested; a processing import finalizes
    // `cancelled` between batches.
    cancelRequestedAt: timestamp(timestampConfig),
    // The run that owns a `processing` conversion-events import: set on every
    // claim, and every write of the run (progress, batches, finish, fail,
    // requeue) is fenced by it, so a stalled worker that wakes up after another
    // took over writes nothing.
    claimToken: text(),
    resultSummary: jsonb().$type<ImportResultSummary>().default({}).notNull(),
  },
  (table) => [
    index("Import_workspaceId_status_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
      table.status.asc().nullsLast(),
    ),
    index("Import_workspaceId_type_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
      table.type.asc().nullsLast(),
    ),
    index("Import_inboxId_type_idx").using(
      "btree",
      table.inboxId.asc().nullsLast(),
      table.type.asc().nullsLast(),
    ),
    index("Import_fileId_idx").using("btree", table.fileId.asc().nullsLast()),
    uniqueIndex("Import_products_active_idx")
      .on(table.workspaceId)
      .where(
        sql`${table.type} = 'products' AND ${table.status} IN ('pending', 'processing')`,
      ),
    // One live REAL conversion-events import per destination inbox: a preview
    // (`meta.dryRun`) stores nothing, so it does not take the slot. The CHECK
    // below keeps `inboxId` non-null for the type, so a NULL cannot escape this
    // index.
    uniqueIndex("Import_conversionEvents_active_idx")
      .on(table.workspaceId, table.inboxId)
      .where(
        sql`${table.type} = 'conversionEvents' AND ${table.status} IN ('pending', 'processing') AND COALESCE(${table.meta}->>'dryRun', 'false') <> 'true'`,
      ),
    check(
      "Import_conversionEvents_inboxId_check",
      sql`${table.type} <> 'conversionEvents' OR ${table.inboxId} IS NOT NULL`,
    ),
    index("Import_userId_idx")
      .on(table.userId)
      .where(sql`${table.userId} IS NOT NULL`),
  ],
)
