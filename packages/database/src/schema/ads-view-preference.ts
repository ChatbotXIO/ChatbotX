import {
  index,
  jsonb,
  pgTable,
  primaryKey,
  timestamp,
} from "drizzle-orm/pg-core"
import type {
  AdsOverviewCards,
  AdsViewColumns,
} from "../partials/ads-view-preference"
import { bigintAsString, timestampConfig } from "../partials/shared"
import { userModel } from "./auth-user"
import { workspaceModel } from "./workspace"

/**
 * One user's Ads report view in one workspace: the column layout and the
 * Overview cards they turned off. A personal setting, so it is keyed by
 * (workspace, user), goes with either by cascade and is never copied by
 * templates. A null column reads as the default view.
 */
export const adsViewPreferenceModel = pgTable(
  "AdsViewPreference",
  {
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    userId: bigintAsString()
      .notNull()
      .references(() => userModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    columns: jsonb().$type<AdsViewColumns>(),
    overviewCards: jsonb().$type<AdsOverviewCards>(),
    updatedAt: timestamp(timestampConfig).notNull().defaultNow(),
  },
  (table) => [
    // Leads with workspaceId, so it also serves the Workspace cascade lookup.
    primaryKey({
      columns: [table.workspaceId, table.userId],
      name: "AdsViewPreference_pkey",
    }),
    // The User cascade lookup.
    index("AdsViewPreference_userId_idx").on(table.userId),
  ],
)
