import { jsonb, pgTable, uniqueIndex } from "drizzle-orm/pg-core"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { integrationModel } from "./integration-base"
import { workspaceModel } from "./workspace"

/**
 * A workspace's own ElevenLabs account, used to read Posts AI voice-overs.
 * `auth` holds the API key (`secretText`) and never reaches a client. The
 * server decides the API host, so there is no base URL column. The speech
 * model is the Posts "AI in use" voice choice.
 */
export const integrationElevenLabsModel = pgTable(
  "IntegrationElevenLabs",
  {
    ...sharedColumns,
    auth: jsonb().notNull(),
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
  },
  (table) => [
    uniqueIndex("IntegrationElevenLabs_workspaceId_key").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
    uniqueIndex("IntegrationElevenLabs_integrationId_key").using(
      "btree",
      table.integrationId.asc().nullsLast(),
    ),
  ],
)
