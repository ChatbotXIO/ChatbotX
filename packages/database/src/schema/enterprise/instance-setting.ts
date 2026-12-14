import { pgTable, text, uniqueIndex } from "drizzle-orm/pg-core"
import { sharedColumns } from "../../partials/shared"

/**
 * Small deployment-wide key/value store for state that belongs to the install
 * rather than to a workspace or user: the license `installationId` (generated
 * on first boot, kept across restores) and the last license-refresh outcome.
 * Never holds secrets.
 */
export const instanceSettingModel = pgTable(
  "InstanceSetting",
  {
    ...sharedColumns,
    key: text().notNull(),
    value: text().notNull(),
  },
  (table) => [uniqueIndex("InstanceSetting_key_key").on(table.key)],
)
