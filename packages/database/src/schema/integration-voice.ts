import { index, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { inboxModel } from "./inbox"
import { workspaceModel } from "./workspace"

export type TwilioPreviousVoiceConfig = {
  voiceUrl: string | null
  voiceMethod: string | null
  statusCallback: string | null
  statusCallbackMethod: string | null
  voiceApplicationSid: string | null
}

export const voiceProviders = ["twilio", "audiocodes"] as const
export type VoiceProvider = (typeof voiceProviders)[number]

export const integrationVoiceModel = pgTable(
  "IntegrationVoice",
  {
    ...sharedColumns,
    auth: jsonb().$type<{ [x: string]: unknown }>().notNull(),
    name: text().notNull(),
    provider: text().$type<VoiceProvider>().notNull(),
    phoneNumber: text().notNull(),
    providerNumberId: text(),
    previousVoiceConfig: jsonb().$type<TwilioPreviousVoiceConfig>(),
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
    index("IntegrationVoice_workspaceId_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
    uniqueIndex("IntegrationVoice_inboxId_key").using(
      "btree",
      table.inboxId.asc().nullsLast(),
    ),
    uniqueIndex("IntegrationVoice_phoneNumber_key").using(
      "btree",
      table.phoneNumber.asc().nullsLast(),
    ),
  ],
)
