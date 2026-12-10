import { pgTable, primaryKey, timestamp } from "drizzle-orm/pg-core"
import { bigintAsString, timestampConfig } from "../partials/shared"

/**
 * Per message database: "this database holds messages of this conversation,
 * none older than `oldestMessageAt`". Lets a reader bound the Message
 * hypertable scan by time instead of planning every chunk.
 *
 * Maintained only by the `Message_conversation_message_floor_trigger` AFTER INSERT
 * trigger on `Message` (see the `conversation_message_floor` migrations); never
 * written from application code. Floors only go down, so deleting messages
 * leaves a valid (lower) floor. Plain table (not a hypertable), no FKs, like the
 * message tables it describes.
 */
export const conversationMessageFloorModel = pgTable(
  "ConversationMessageFloor",
  {
    workspaceId: bigintAsString().notNull(),
    conversationId: bigintAsString().notNull(),
    oldestMessageAt: timestamp(timestampConfig).notNull(),
    createdAt: timestamp(timestampConfig).defaultNow().notNull(),
    updatedAt: timestamp(timestampConfig).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.conversationId] }),
  ],
)
