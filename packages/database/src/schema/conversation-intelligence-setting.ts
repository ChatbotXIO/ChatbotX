import {
  boolean,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import type { AIAgentModelConfig } from "../partials/ai"
import { intelligenceReasoning } from "../partials/conversation-intelligence"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { workspaceModel } from "./workspace"

export const conversationIntelligenceReasoning = pgEnum(
  "conversationIntelligenceReasoning",
  intelligenceReasoning.options as [
    (typeof intelligenceReasoning.options)[number],
    ...(typeof intelligenceReasoning.options)[number][],
  ],
)
export const conversationIntelligenceSettingModel = pgTable(
  "ConversationIntelligenceSetting",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, { onDelete: "cascade" }),
    enabled: boolean().notNull().default(false),
    enabledAt: timestamp(timestampConfig),
    activationVersion: integer().notNull().default(0),
    version: integer().notNull().default(0),
    idleSeconds: integer().notNull().default(600),
    intents: jsonb().$type<string[]>().notNull(),
    intentDefaultsVersion: integer().notNull().default(1),
    orderedModels: jsonb().$type<AIAgentModelConfig[]>().notNull(),
    retentionCursor: bigintAsString(),
    reconciledAt: timestamp(timestampConfig),
    reasoning: conversationIntelligenceReasoning().notNull().default("low"),
  },
  (table) => [
    uniqueIndex("ConversationIntelligenceSetting_workspaceId_key").on(
      table.workspaceId,
    ),
  ],
)
