import {
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import { bigintAsString, timestampConfig } from "../partials/shared"
import { contactModel } from "./contact"
import { contactInboxModel } from "./contact-inbox"
import { leaderboardModel } from "./leaderboard"
import { workspaceModel } from "./workspace"

/**
 * The short personal link to a public leaderboard (`/lb/<code>`), one per
 * (leaderboard, contact inbox). `{{leaderboard_code:<leaderboardId>}}` fills a
 * message with `code`; opening `/lb/<code>` shows the board with that
 * contact's rank and referral button, so the long signed view token never has
 * to travel in the message.
 *
 * The row is reused on every send (same code) and each send pushes
 * `expiresAt` 30 days forward, so the table grows with participants, not with
 * messages.
 */
export const leaderboardViewLinkModel = pgTable(
  "LeaderboardViewLink",
  {
    leaderboardId: bigintAsString()
      .notNull()
      .references(() => leaderboardModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    contactInboxId: bigintAsString()
      .notNull()
      .references(() => contactInboxModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    contactId: bigintAsString()
      .notNull()
      .references(() => contactModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    code: text().notNull(),
    expiresAt: timestamp(timestampConfig).notNull(),
    createdAt: timestamp(timestampConfig).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.leaderboardId, table.contactInboxId] }),
    uniqueIndex("LeaderboardViewLink_code_key").using(
      "btree",
      table.code.asc().nullsLast(),
    ),
    index("LeaderboardViewLink_contactInboxId_idx").using(
      "btree",
      table.contactInboxId.asc().nullsLast(),
    ),
    index("LeaderboardViewLink_contactId_idx").using(
      "btree",
      table.contactId.asc().nullsLast(),
    ),
    index("LeaderboardViewLink_workspaceId_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
  ],
)
