import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const leaderboardViewLinkRelations = defineRelationsPart(
  schema,
  (r) => ({
    leaderboardViewLinkModel: {
      leaderboard: r.one.leaderboardModel({
        from: r.leaderboardViewLinkModel.leaderboardId,
        to: r.leaderboardModel.id,
        optional: false,
      }),
      contactInbox: r.one.contactInboxModel({
        from: r.leaderboardViewLinkModel.contactInboxId,
        to: r.contactInboxModel.id,
        optional: false,
        alias: "leaderboardViewLink_contactInbox",
      }),
    },
  }),
)
