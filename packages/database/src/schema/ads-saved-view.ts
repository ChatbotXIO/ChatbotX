import { sql } from "drizzle-orm"
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import { ADS_SAVED_VIEW_NAME_MAX_LENGTH } from "../partials/ads-saved-view"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { userModel } from "./auth-user"
import { workspaceModel } from "./workspace"

/**
 * A saved view of the Ads > Campaigns tab: a name and the filters, columns and
 * sort it restores. Shared (`ownerUserId` NULL: every member who reads Ads sees
 * it) or personal (`ownerUserId` is the member who sees it, so the scope cannot
 * disagree with a second column). Never copied by templates: it points at the
 * ad accounts of this workspace. `config` is validated on write and read
 * leniently, because a view outlives the filter values it names.
 */
export const adsSavedViewModel = pgTable(
  "AdsSavedView",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    ownerUserId: bigintAsString().references(() => userModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    }),
    name: text().notNull(),
    config: jsonb().$type<Record<string, unknown>>().notNull(),
  },
  (table) => [
    // One name per scope: all shared views of a workspace share one namespace,
    // each member has their own (user ids are never 0, so 0 stands for shared). Leads with workspaceId, so it also serves the
    // Workspace cascade lookup.
    uniqueIndex("AdsSavedView_workspaceId_scope_name_key").on(
      table.workspaceId,
      sql`coalesce(${table.ownerUserId}, 0)`,
      sql`lower(${table.name})`,
    ),
    // The User cascade lookup.
    index("AdsSavedView_ownerUserId_idx")
      .on(table.ownerUserId)
      .where(sql`${table.ownerUserId} IS NOT NULL`),
    check(
      "AdsSavedView_name_check",
      sql`${table.name} = btrim(${table.name}) AND char_length(${table.name}) BETWEEN 1 AND ${sql.raw(String(ADS_SAVED_VIEW_NAME_MAX_LENGTH))}`,
    ),
  ],
)
