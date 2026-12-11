import { sql } from "drizzle-orm"
import {
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core"
import { mediaLibraryFileStatuses } from "../partials/media-library-file"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { mediaLibraryFolderModel } from "./media-library-folder"
import { workspaceModel } from "./workspace"

export const mediaLibraryFileStatus = pgEnum(
  "MediaLibraryFileStatus",
  mediaLibraryFileStatuses,
)

export const mediaLibraryFileModel = pgTable(
  "MediaLibraryFile",
  {
    ...sharedColumns,
    name: text().notNull(),
    path: text().notNull(),
    mimeType: text().notNull(),
    size: integer().notNull(),
    isFavourite: boolean().notNull().default(false),
    // Made by an AI model. The label travels with the file, so a post that
    // picks the file later still knows (see `AiMediaJob`).
    aiGenerated: boolean().notNull().default(false),
    // Normalization for the networks. Only `createFile` writes `processing`;
    // every other insert writes `ready` explicitly.
    status: mediaLibraryFileStatus().notNull().default("ready"),
    statusReason: text(),
    // The file as uploaded, kept after normalization replaces `path`: flows
    // and saved replies hold its URL. Never copied by a template.
    originalPath: text(),
    width: integer(),
    height: integer(),
    durationMs: integer(),
    lastAccessedAt: timestamp(timestampConfig),
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    folderId: bigintAsString().references(() => mediaLibraryFolderModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
  },
  (table) => [
    index("MediaLibraryFile_workspaceId_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
    index("MediaLibraryFile_folderId_idx").using(
      "btree",
      table.folderId.asc().nullsLast(),
    ),
    // The hourly sweep of files stuck in `processing`.
    index("MediaLibraryFile_processing_idx")
      .using("btree", table.updatedAt.asc(), table.id.asc())
      .where(sql`${table.status} = 'processing'`),
  ],
)
