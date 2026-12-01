import {
  index,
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
import { inboxModel } from "./inbox"
import { workspaceModel } from "./workspace"

/**
 * The picture of a post creator a channel reports (`ChannelPost.authorExternalId`
 * on an inbox): one row per (inbox, creator), created lazily when the posts
 * list shows that creator, so all of their posts share one stored copy.
 */
export const channelPostAuthorModel = pgTable(
  "ChannelPostAuthor",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    inboxId: bigintAsString()
      .notNull()
      .references(() => inboxModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    // The creator id the channel reported, as in `ChannelPost.authorExternalId`.
    externalId: text().notNull(),
    // Storage path of OUR re-hosted copy of the picture (the network's own URLs
    // expire); null until fetched or when the creator has none.
    avatar: text(),
    // When the last fetch ran, successful or not: a failure retries after a day.
    avatarFetchedAt: timestamp(timestampConfig),
  },
  (table) => [
    uniqueIndex("ChannelPostAuthor_inboxId_externalId_key").on(
      table.inboxId,
      table.externalId,
    ),
    index("ChannelPostAuthor_workspaceId_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
  ],
)
