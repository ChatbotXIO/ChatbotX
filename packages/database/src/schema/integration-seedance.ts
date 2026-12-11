import { boolean, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { integrationModel } from "./integration-base"
import { workspaceModel } from "./workspace"

/**
 * A workspace's own Seedance (BytePlus ModelArk) account, used to make AI
 * videos. `auth` holds the API key (`secretText`) and never reaches a client.
 * The server decides the API host, so there is no base URL column.
 */
export const integrationSeedanceModel = pgTable(
  "IntegrationSeedance",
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
    model: text().notNull(),
    /** The seller's default output resolution (one the model allows); a create-media request may override it. Every insert writes it (a drizzle `.default()` is not trusted: the DB default is only a backstop). */
    resolution: text().notNull().default("720p"),
    /** The seller's default for the provider's `AI Generated` watermark. */
    watermark: boolean().notNull().default(false),
  },
  (table) => [
    uniqueIndex("IntegrationSeedance_workspaceId_key").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
    uniqueIndex("IntegrationSeedance_integrationId_key").using(
      "btree",
      table.integrationId.asc().nullsLast(),
    ),
  ],
)
