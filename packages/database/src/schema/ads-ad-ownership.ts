import { sql } from "drizzle-orm"
import {
  check,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core"
import type { AdsAdOwnershipNetwork } from "../partials/ads-attribution"
import { bigintAsString, timestampConfig } from "../partials/shared"
import { workspaceModel } from "./workspace"

/**
 * Which ad account an ad belongs to, kept from the network inventory reads the
 * Ads reports already do. Our attribution facts store the clicked ad key but no
 * ad account, so the workspace's ad account selection filters facts through
 * this table in SQL. `adKey` is the key facts and clicks store: Meta's ad id,
 * TikTok's ad id (`ad_id_v2`) and every creative id that names it. A missing
 * row means "owner not known yet": the selection then hides the fact, it never
 * widens. Derived data (rebuilt by the next read), never copied by templates.
 */
export const adsAdOwnershipModel = pgTable(
  "AdsAdOwnership",
  {
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    network: text().$type<AdsAdOwnershipNetwork>().notNull(),
    adKey: text().notNull(),
    adAccountId: text().notNull(),
    campaignId: text(),
    updatedAt: timestamp(timestampConfig).defaultNow().notNull(),
  },
  (table) => [
    // Leads with workspaceId, so it also serves the Workspace cascade lookup
    // and the fact filter's EXISTS (one probe per distinct ad key).
    primaryKey({ columns: [table.workspaceId, table.network, table.adKey] }),
    index("AdsAdOwnership_workspaceId_network_adAccountId_idx").on(
      table.workspaceId,
      table.network,
      table.adAccountId,
    ),
    check(
      "AdsAdOwnership_network_check",
      sql`${table.network} IN ('meta', 'tiktok')`,
    ),
  ],
)
