import { sql } from "drizzle-orm"
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import { bigintAsString, timestampConfig } from "../partials/shared"
import { contactModel } from "./contact"
import { contactInboxModel } from "./contact-inbox"
import { leaderboardModel } from "./leaderboard"
import { miniAppModel } from "./mini-app"
import { minigameModel } from "./minigame"
import { workspaceModel } from "./workspace"

/**
 * A contact's short personal link to a public tool page — `/lb/<code>`
 * (leaderboard), `/mg/<code>` (minigame), `/ma/<code>` (Mini App). A flow
 * fills `{{leaderboard_code:<id>}}` / `{{minigame_code:<id>}}` /
 * `{{mini_app_code:<id>}}` with `code`; opening the link redirects to the
 * tool's page with a signed token minted at that moment, so the long token
 * never has to travel in a message.
 *
 * Exactly one target column is set. A row is reused on every send (same
 * code) and each send pushes `expiresAt` forward, so the table grows with the
 * contacts a tool reached, not with messages. Leaderboard and minigame links
 * are per contact inbox (their token names one); Mini App links per contact.
 */
export const shortLinkModel = pgTable(
  "ShortLink",
  {
    code: text().primaryKey(),
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    contactId: bigintAsString()
      .notNull()
      .references(() => contactModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    contactInboxId: bigintAsString().references(() => contactInboxModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    }),
    leaderboardId: bigintAsString().references(() => leaderboardModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    }),
    minigameId: bigintAsString().references(() => minigameModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    }),
    miniAppId: bigintAsString().references(() => miniAppModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    }),
    expiresAt: timestamp(timestampConfig).notNull(),
    createdAt: timestamp(timestampConfig).defaultNow().notNull(),
  },
  (table) => [
    check(
      "ShortLink_one_target_check",
      sql`num_nonnulls(${table.leaderboardId}, ${table.minigameId}, ${table.miniAppId}) = 1`,
    ),
    uniqueIndex("ShortLink_leaderboardId_contactInboxId_key")
      .using(
        "btree",
        table.leaderboardId.asc().nullsLast(),
        table.contactInboxId.asc().nullsLast(),
      )
      .where(sql`${table.leaderboardId} IS NOT NULL`),
    uniqueIndex("ShortLink_minigameId_contactInboxId_key")
      .using(
        "btree",
        table.minigameId.asc().nullsLast(),
        table.contactInboxId.asc().nullsLast(),
      )
      .where(sql`${table.minigameId} IS NOT NULL`),
    uniqueIndex("ShortLink_miniAppId_contactId_key")
      .using(
        "btree",
        table.miniAppId.asc().nullsLast(),
        table.contactId.asc().nullsLast(),
      )
      .where(sql`${table.miniAppId} IS NOT NULL`),
    index("ShortLink_contactInboxId_idx")
      .using("btree", table.contactInboxId.asc().nullsLast())
      .where(sql`${table.contactInboxId} IS NOT NULL`),
    index("ShortLink_contactId_idx").using(
      "btree",
      table.contactId.asc().nullsLast(),
    ),
    index("ShortLink_workspaceId_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
  ],
)
