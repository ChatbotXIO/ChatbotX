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
import type {
  InstagramConversationStarter,
  InstagramPersistentMenu,
  IntegrationUserInfo,
} from "../partials"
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
 * Enforces that a Meta IG account backs exactly one integration.
 *
 * Exported so callers can recognise this specific collision: the table has
 * more than one unique index, and this one means "already connected" rather
 * than a bug (mirrors `WHATSAPP_PHONE_NUMBER_UNIQUE_CONSTRAINT`).
 */
export const INSTAGRAM_IG_ID_UNIQUE_CONSTRAINT = "IntegrationInstagram_igId_key"

export const integrationInstagramModel = pgTable(
  "IntegrationInstagram",
  {
    ...sharedColumns,
    auth: jsonb().notNull(),
    userInfo: jsonb().$type<IntegrationUserInfo>(),
    igId: text().notNull(),
    pageId: text().notNull(),
    name: text().notNull(),
    username: text().notNull(),
    coexistEnabled: boolean().notNull().default(false),
    coexistAiReadsSyncedHistory: boolean().notNull().default(false),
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
    conversationStarters: jsonb()
      .$type<InstagramConversationStarter>()
      .array()
      .default(sql`[]`)
      .notNull(),
    persistentMenus: jsonb()
      .$type<InstagramPersistentMenu>()
      .array()
      .default(sql`[]`)
      .notNull(),
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
        name: "IntegrationInstagram_workspaceId_fkey",
      }),
    inboxId: bigintAsString()
      .notNull()
      .references(() => inboxModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
        name: "IntegrationInstagram_inboxId_fkey",
      }),
    welcomeFlowId: bigintAsString().references(() => flowModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
      name: "IntegrationInstagram_welcomeFlowId_fkey",
    }),
    type: text()
      .$type<"instagram" | "facebook">()
      .default("instagram")
      .notNull(),
    tokenRefreshError: text(),
  },
  (table) => [
    foreignKey({
      name: "IntegrationInstagram_capiSettingsUpdatedById_User_id_fkey",
      columns: [table.capiSettingsUpdatedById],
      foreignColumns: [userModel.id],
    })
      .onDelete("set null")
      .onUpdate("cascade"),
    index("IntegrationInstagram_capiSettingsUpdatedById_idx")
      .on(table.capiSettingsUpdatedById)
      .where(sql`${table.capiSettingsUpdatedById} IS NOT NULL`),
    index("IntegrationInstagram_workspaceId_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
    index("IntegrationInstagram_welcomeFlowId_idx").using(
      "btree",
      table.welcomeFlowId.asc().nullsLast(),
    ),
    uniqueIndex("IntegrationInstagram_inboxId_key").using(
      "btree",
      table.inboxId.asc().nullsLast(),
    ),
    uniqueIndex(INSTAGRAM_IG_ID_UNIQUE_CONSTRAINT).using(
      "btree",
      table.igId.asc().nullsLast(),
    ),
  ],
)
