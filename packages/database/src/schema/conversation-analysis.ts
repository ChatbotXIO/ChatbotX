import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import type {
  IntelligenceOutput,
  IntelligenceSource,
} from "../partials/conversation-intelligence"
import type { IntelligenceDetails } from "../partials/customer-issue"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { conversationEpisodeModel } from "./conversation-episode"
import { workspaceModel } from "./workspace"

export const conversationAnalysisModel = pgTable(
  "ConversationAnalysis",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, { onDelete: "cascade" }),
    episodeId: bigintAsString()
      .notNull()
      .references(() => conversationEpisodeModel.id, { onDelete: "cascade" }),
    sourceRevision: integer().notNull(),
    settingsVersion: integer().notNull(),
    versionNo: integer().notNull(),
    schemaVersion: integer().notNull().default(1),
    promptVersion: integer().notNull().default(1),
    contentLanguage: text().notNull(),
    details: jsonb().$type<IntelligenceDetails>(),
    output: jsonb().$type<IntelligenceOutput>().notNull(),
    sources: jsonb().$type<IntelligenceSource[]>().notNull(),
    coverage: jsonb()
      .$type<{
        eligible: number
        included: number
        omitted: number
        partial: boolean
      }>()
      .notNull(),
    model: text().notNull(),
    triggerOrigin: text().notNull(),
    requestedBy: text(),
    operationId: text().notNull(),
    usage: jsonb()
      .$type<{ inputTokens: number; outputTokens: number }>()
      .notNull(),
    analyzedAt: timestamp(timestampConfig).notNull().defaultNow(),
  },
  (table) => [
    index("ConversationAnalysis_workspaceId_idx").on(
      table.workspaceId,
      table.analyzedAt,
    ),
    index("ConversationAnalysis_episodeId_idx").on(table.episodeId),
    uniqueIndex("ConversationAnalysis_tuple_key").on(
      table.workspaceId,
      table.episodeId,
      table.sourceRevision,
      table.settingsVersion,
    ),
    uniqueIndex("ConversationAnalysis_version_key").on(
      table.episodeId,
      table.versionNo,
    ),
  ],
)
