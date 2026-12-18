import { index, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { inboxModel } from "./inbox"
import { workspaceModel } from "./workspace"

export type SmsServiceAuth = {
  authType: "custom"
  provider: "twilio"
  accountSid: string
  authTokenEncrypted: string
}

/** Non-secret pointer: the connection engine (`ChannelSatelliteTable`) and channel registry need an `auth` column; the secret lives only on the service row. */
export type SmsNumberAuth = {
  authType: "custom"
  provider: "twilio"
  serviceId: string
}

export const integrationSmsServiceModel = pgTable(
  "IntegrationSmsService",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    accountSid: text().notNull(),
    auth: jsonb().$type<SmsServiceAuth>().notNull(),
    messagingServiceSid: text().notNull(),
    webhookBaseUrl: text().notNull(),
  },
  (table) => [
    index("IntegrationSmsService_workspaceId_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
    uniqueIndex("IntegrationSmsService_workspaceId_accountSid_key").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
      table.accountSid.asc().nullsLast(),
    ),
  ],
)

export const integrationSmsModel = pgTable(
  "IntegrationSms",
  {
    ...sharedColumns,
    auth: jsonb().$type<SmsNumberAuth>().notNull(),
    name: text().notNull(),
    // E.164
    phoneNumber: text().notNull(),
    // Twilio PN... sid
    providerNumberId: text().notNull(),
    // NO ACTION on delete: checked at statement end, so a workspace cascade
    // deletes the service and its numbers together.
    serviceId: bigintAsString()
      .notNull()
      .references(() => integrationSmsServiceModel.id, {
        onUpdate: "cascade",
      }),
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    inboxId: bigintAsString()
      .notNull()
      .references(() => inboxModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
  },
  (table) => [
    index("IntegrationSms_workspaceId_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
    index("IntegrationSms_serviceId_idx").using(
      "btree",
      table.serviceId.asc().nullsLast(),
    ),
    uniqueIndex("IntegrationSms_inboxId_key").using(
      "btree",
      table.inboxId.asc().nullsLast(),
    ),
    uniqueIndex("IntegrationSms_phoneNumber_key").using(
      "btree",
      table.phoneNumber.asc().nullsLast(),
    ),
  ],
)
