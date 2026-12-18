import type { EncryptedData } from "@chatbotx.io/encryption"
import { sql } from "drizzle-orm"
import {
  boolean,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import type { IntegrationUserInfo } from "../partials/integration"
import type {
  MessengerConversationStarter,
  MessengerPersistentMenu,
  MessengerPersona,
} from "../partials/integration-messenger"
import {
  metaCapiBusinessIdColumn,
  metaCapiSetupAuditColumns,
} from "../partials/meta-capi-setup"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { userModel } from "./auth-user"
import { flowModel } from "./flow"
import { inboxModel } from "./inbox"
import { workspaceModel } from "./workspace"

/**
 * Enforces that a Meta page backs exactly one integration.
 *
 * Exported so callers can recognise this specific collision: the table has
 * more than one unique index, and this one means "already connected" rather
 * than a bug (mirrors `WHATSAPP_PHONE_NUMBER_UNIQUE_CONSTRAINT`).
 */
export const MESSENGER_PAGE_ID_UNIQUE_CONSTRAINT =
  "IntegrationMessenger_pageId_key"

export const integrationMessengerModel = pgTable(
  "IntegrationMessenger",
  {
    ...sharedColumns,
    auth: jsonb().notNull(),
    userInfo: jsonb().$type<IntegrationUserInfo>(),
    pageId: text().notNull(),
    name: text().notNull(),
    conversationStarters: jsonb()
      .$type<MessengerConversationStarter[]>()
      .default(sql`[]`)
      .notNull(),
    persistentMenus: jsonb()
      .$type<MessengerPersistentMenu[]>()
      .default(sql`[]`)
      .notNull(),
    personas: jsonb().$type<MessengerPersona[]>().default(sql`[]`).notNull(),
    personaId: text(),
    coexistEnabled: boolean().notNull().default(false),
    coexistAiReadsSyncedHistory: boolean().notNull().default(false),
    // Helper accounts ("nick phụ") answer and like this page's comments with
    // their own page token — see `FacebookPageHelperAccount`.
    commentHelperEnabled: boolean().notNull().default(false),
    // Also use them for comment replies typed in the Inbox (never for DMs).
    commentHelperForInboxReplies: boolean().notNull().default(false),
    // With no usable helper left: false = do not send (protects the admin
    // account), true = send with the page's own token.
    commentHelperFallbackToMainToken: boolean().notNull().default(false),
    hasCapiScope: boolean().notNull().default(false),
    capiScopeCheckedAt: timestamp(timestampConfig),
    datasetId: text(),
    capiAccessToken: jsonb().$type<EncryptedData>(),
    capiDisconnectedAt: timestamp(timestampConfig),
    // Meta Events Manager "test_event_code": while set, every CAPI event for
    // this integration is routed to the dataset's Test Events view.
    capiTestEventCode: text(),
    ...metaCapiSetupAuditColumns,
    ...metaCapiBusinessIdColumn,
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
    welcomeFlowId: bigintAsString().references(() => flowModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    syncTagEnabledAt: timestamp(timestampConfig),
    tokenRefreshError: text(),
    // Flow started when a partner hands a conversation back (control_passed).
    handoverResumeFlowId: bigintAsString().references(() => flowModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
  },
  (table) => [
    foreignKey({
      name: "IntegrationMessenger_capiSettingsUpdatedById_User_id_fkey",
      columns: [table.capiSettingsUpdatedById],
      foreignColumns: [userModel.id],
    })
      .onDelete("set null")
      .onUpdate("cascade"),
    index("IntegrationMessenger_capiSettingsUpdatedById_idx")
      .on(table.capiSettingsUpdatedById)
      .where(sql`${table.capiSettingsUpdatedById} IS NOT NULL`),
    // The Meta ads grant holder check finds Lead Ads Pages by the Facebook user
    // that authorized the Messenger integration.
    index("IntegrationMessenger_userInfoUserId_idx")
      .using("btree", sql`(${table.userInfo}->>'userId')`)
      .where(sql`${table.userInfo} IS NOT NULL`),
    index("IntegrationMessenger_workspaceId_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
    index("IntegrationMessenger_welcomeFlowId_idx").using(
      "btree",
      table.welcomeFlowId.asc().nullsLast(),
    ),
    index("IntegrationMessenger_handoverResumeFlowId_idx").using(
      "btree",
      table.handoverResumeFlowId.asc().nullsLast(),
    ),
    uniqueIndex("IntegrationMessenger_inboxId_key").using(
      "btree",
      table.inboxId.asc().nullsLast(),
    ),
    uniqueIndex(MESSENGER_PAGE_ID_UNIQUE_CONSTRAINT).using(
      "btree",
      table.pageId.asc().nullsLast(),
    ),
  ],
)
