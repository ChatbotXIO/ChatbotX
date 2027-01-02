import { sql } from "drizzle-orm"
import {
  type AnyPgColumn,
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
  type IntelligenceLease,
  type IntelligenceManualRequest,
  type IntelligenceSource,
  intelligenceJobState,
  intelligenceReason,
} from "../partials/conversation-intelligence"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { contactModel } from "./contact"
import { conversationModel } from "./conversation"
import { inboxModel } from "./inbox"
import { issuePriorityEnum } from "./intelligence-priority"
import { workspaceModel } from "./workspace"

export const conversationIntelligenceJobState = pgEnum(
  "conversationIntelligenceJobState",
  intelligenceJobState.options as [
    (typeof intelligenceJobState.options)[number],
    ...(typeof intelligenceJobState.options)[number][],
  ],
)
export const conversationIntelligenceReason = pgEnum(
  "conversationIntelligenceReason",
  intelligenceReason.options as [
    (typeof intelligenceReason.options)[number],
    ...(typeof intelligenceReason.options)[number][],
  ],
)
/**
 * An episode the analysis schedule may still run: the customer wrote in it and
 * it is not finished. Shared by the partial index and the `due` query, because
 * PostgreSQL uses a partial index only when the query repeats its predicate.
 */
export const episodeWorkSql = (table: {
  sources: AnyPgColumn
  jobState: AnyPgColumn
}) =>
  sql`${table.sources} @> '[{"role":"customer"}]'::jsonb AND ${table.jobState} IN ('pending', 'running', 'failed')`

export const conversationEpisodeModel = pgTable(
  "ConversationEpisode",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, { onDelete: "cascade" }),
    conversationId: bigintAsString()
      .notNull()
      .references(() => conversationModel.id, { onDelete: "cascade" }),
    contactId: bigintAsString()
      .notNull()
      .references(() => contactModel.id, { onDelete: "cascade" }),
    inboxId: bigintAsString()
      .notNull()
      .references(() => inboxModel.id, { onDelete: "cascade" }),
    activationVersion: integer().notNull(),
    activationStartedAt: timestamp(timestampConfig).notNull(),
    startedAt: timestamp(timestampConfig).notNull(),
    lastEligibleAt: timestamp(timestampConfig).notNull(),
    closedAt: timestamp(timestampConfig),
    closeReason: text(),
    sourceRevision: integer().notNull().default(1),
    settingsVersion: integer().notNull(),
    eligibleMessageCount: integer().notNull().default(0),
    sources: jsonb().$type<IntelligenceSource[]>().notNull(),
    autoDueAt: timestamp(timestampConfig).notNull(),
    dueAt: timestamp(timestampConfig).notNull(),
    jobState: conversationIntelligenceJobState().notNull().default("pending"),
    attempts: integer().notNull().default(0),
    processingSnapshot: jsonb().$type<IntelligenceLease>(),
    manualRequest: jsonb().$type<IntelligenceManualRequest>(),
    // Logical pointer avoids a cascade cycle; reads always scope to this episode.
    latestAnalysisId: bigintAsString(),
    /**
     * The latest analysis's priority when it needs attention (URGENT..LOW),
     * else null; written with latestAnalysisId so the Needs Attention count
     * reads a small partial index instead of every conversation.
     */
    attentionPriority: issuePriorityEnum(),
    errorCode: conversationIntelligenceReason(),
  },
  (table) => [
    index("ConversationEpisode_workspaceId_idx").on(table.workspaceId),
    index("ConversationEpisode_conversationId_idx").on(
      table.conversationId,
      table.startedAt,
      table.id,
    ),
    index("ConversationEpisode_contactId_idx").on(table.contactId),
    index("ConversationEpisode_inboxId_idx").on(table.inboxId),
    index("ConversationEpisode_dueAt_idx").on(
      table.jobState,
      table.dueAt,
      table.id,
    ),
    index("ConversationEpisode_work_idx")
      .on(table.workspaceId, table.dueAt, table.id)
      .where(episodeWorkSql(table)),
    index("ConversationEpisode_attention_idx")
      .on(table.workspaceId, table.conversationId)
      .where(
        sql`${table.attentionPriority} IS NOT NULL AND ${table.latestAnalysisId} IS NOT NULL`,
      ),
    uniqueIndex("ConversationEpisode_open_key")
      .on(table.workspaceId, table.conversationId)
      .where(sql`${table.closedAt} IS NULL`),
  ],
)
