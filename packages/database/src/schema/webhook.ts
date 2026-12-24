import { boolean, index, pgTable, text, timestamp } from "drizzle-orm/pg-core"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { folderModel } from "./folder"
import { workspaceModel } from "./workspace"

export const webhookModel = pgTable(
  "Webhook",
  {
    ...sharedColumns,
    name: text().notNull(),
    active: boolean().notNull().default(true),
    folderId: bigintAsString().references(() => folderModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    url: text().notNull(),
    // Encrypted `whsec_...` signing secrets (associated data: workspace + webhook).
    // NULL until the webhook is first signed (existing rows are backfilled).
    // Read only through `webhookColumnsWithoutSecrets` or the privileged accessor.
    signingSecret: text(),
    previousSigningSecret: text(),
    // End of the rotation grace window: both secrets sign until then.
    previousSecretExpiresAt: timestamp(timestampConfig),
    // Circuit breaker: temporary pause (deliveries are pushed back) ...
    pausedUntil: timestamp(timestampConfig),
    // ... and permanent disable (for example after a 410). "Resume" clears both.
    disabledAt: timestamp(timestampConfig),
    disabledReason: text(),
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
  },
  (table) => [
    index("Webhook_workspaceId_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
    index("Webhook_folderId_idx").using(
      "btree",
      table.folderId.asc().nullsLast(),
    ),
    index("Webhook_workspaceId_active_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
      table.active.asc().nullsLast(),
    ),
  ],
)
