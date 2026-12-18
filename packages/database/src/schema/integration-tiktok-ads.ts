import { sql } from "drizzle-orm"
import { jsonb, pgTable, uniqueIndex } from "drizzle-orm/pg-core"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { integrationModel } from "./integration-base"
import { workspaceModel } from "./workspace"

/** An advertiser account the TikTok user authorized (`/oauth2/advertiser/get/`). */
export type TiktokAdsAdvertiser = { advertiserId: string; name: string }

/**
 * The workspace's TikTok Marketing API authorization (one per workspace). The
 * token does not expire (TikTok v1.3), so there is no expiry column. Not a
 * `Connection`-engine row: it is written by the Ads connect callback only.
 */
export const integrationTiktokAdsModel = pgTable(
  "IntegrationTiktokAds",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    integrationId: bigintAsString()
      .notNull()
      .references(() => integrationModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    // Encrypted `TiktokAdsAuthValue`.
    auth: jsonb().notNull(),
    // Numeric permission ids TikTok granted (`scope` of the token response).
    scopes: jsonb().$type<number[]>().default(sql`'[]'::jsonb`).notNull(),
    advertisers: jsonb()
      .$type<TiktokAdsAdvertiser[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
  },
  (table) => [
    uniqueIndex("IntegrationTiktokAds_integrationId_key").using(
      "btree",
      table.integrationId.asc().nullsLast(),
    ),
    uniqueIndex("IntegrationTiktokAds_workspaceId_key").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
  ],
)
