import { index, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { userModel } from "./auth-user"
import { workspaceModel } from "./workspace"

/**
 * An ad network's piece of advice (`ads.getEntityRecommendations`) that the
 * workspace chose to hide for one object. Our own hide: nothing is sent to the
 * network, and restoring it deletes the row. `adviceKey` is the network's own
 * name for the advice (`type` of the recommendation). Object keys are plain
 * text, no foreign key to the inventory: a hide outlives a re-sync of the
 * object. Operational data: never copied by templates.
 */
export const adsDismissedAdviceModel = pgTable(
  "AdsDismissedAdvice",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    network: text().notNull(),
    level: text().notNull(),
    objectKey: text().notNull(),
    adviceKey: text().notNull(),
    dismissedByUserId: bigintAsString().references(() => userModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
  },
  (table) => [
    // Leads with workspaceId: also the Workspace cascade lookup and the list read.
    uniqueIndex("AdsDismissedAdvice_workspaceId_object_advice_key").on(
      table.workspaceId,
      table.network,
      table.level,
      table.objectKey,
      table.adviceKey,
    ),
    // The User cascade lookup (SET NULL).
    index("AdsDismissedAdvice_dismissedByUserId_idx").on(
      table.dismissedByUserId,
    ),
  ],
)
