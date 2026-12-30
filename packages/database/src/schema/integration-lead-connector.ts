import { jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { integrationModel } from "./integration-base"
import { workspaceModel } from "./workspace"

// Connection-engine satellite. `auth` is stored encrypted: read a token only
// through `integrationLeadConnectorService.getFreshAuth` (`@chatbotx.io/business`),
// never `makeAuthStore`, which refuses this type.
export const integrationLeadConnectorModel = pgTable(
  "IntegrationLeadConnector",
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
    auth: jsonb().notNull(),
    // Written by the connection engine from `candidateToConfig`.
    locationId: text().notNull(),
    companyId: text(),
    locationName: text(),
  },
  (table) => [
    uniqueIndex("IntegrationLeadConnector_integrationId_key").using(
      "btree",
      table.integrationId.asc().nullsLast(),
    ),
    uniqueIndex("IntegrationLeadConnector_workspaceId_key").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
  ],
)
