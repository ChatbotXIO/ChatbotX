import { sql } from "drizzle-orm"
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  timestamp,
} from "drizzle-orm/pg-core"
import type { ReportLayoutColors } from "../partials/conversation-intelligence-report-layout"
import { bigintAsString, timestampConfig } from "../partials/shared"
import { userModel } from "./auth-user"
import { workspaceModel } from "./workspace"

/**
 * The Conversation Intelligence report layout of a workspace: card order,
 * hidden cards and chart colours. Shared by everyone in the workspace (saved
 * changes affect everyone). No row reads as the default
 * layout. Report configuration, not a resource users build, so templates
 * never copy it.
 */
export const conversationIntelligenceReportLayoutModel = pgTable(
  "ConversationIntelligenceReportLayout",
  {
    workspaceId: bigintAsString()
      .primaryKey()
      .references(() => workspaceModel.id, { onDelete: "cascade" }),
    order: jsonb().$type<string[]>().notNull(),
    hidden: jsonb().$type<string[]>().notNull(),
    colors: jsonb().$type<ReportLayoutColors>().notNull(),
    // Optimistic concurrency: a save names the version it was based on.
    version: integer().notNull(),
    updatedById: bigintAsString().references(() => userModel.id, {
      onDelete: "set null",
    }),
    updatedAt: timestamp(timestampConfig).notNull(),
  },
  (table) => [
    check(
      "ConversationIntelligenceReportLayout_version_positive",
      sql`${table.version} > 0`,
    ),
    // The User SET NULL lookup.
    index("ConversationIntelligenceReportLayout_updatedById_idx")
      .on(table.updatedById)
      .where(sql`${table.updatedById} IS NOT NULL`),
  ],
)
