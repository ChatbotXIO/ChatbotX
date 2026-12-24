import {
  boolean,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { inboxModel } from "./inbox"
import { workspaceModel } from "./workspace"

/**
 * A personal TikTok account connected by QR scan (TikTok Web session). `auth`
 * holds the session (cookies + request-signing keys) encrypted
 * (`integrations/tiktok-personal/src/lib/session.ts`), never in clear. The
 * connection state (connected / needs a new scan) lives on the mirrored
 * `Connection` row; this row keeps the account's profile and why its message
 * listener last stopped.
 */
export const integrationTiktokPersonalModel = pgTable(
  "IntegrationTiktokPersonal",
  {
    ...sharedColumns,
    auth: jsonb().$type<{ [x: string]: unknown }>().notNull(),
    /** The account's own TikTok uid. One workspace per account. */
    tiktokUserId: text().notNull(),
    name: text().notNull(),
    /** `@username`, without the `@`. */
    username: text(),
    avatar: text(),
    /** Why the listener last stopped; cleared when it connects again. */
    lastError: text(),
    lastConnectedAt: timestamp(timestampConfig),
    /** Old message sync is on (a `CoexistSyncRun` with channel `tiktokPersonal`). */
    coexistEnabled: boolean().notNull().default(false),
    /** When false, the AI ignores the synced history (see Messenger's column). */
    coexistAiReadsSyncedHistory: boolean().notNull().default(false),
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
    index("IntegrationTiktokPersonal_workspaceId_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
    uniqueIndex("IntegrationTiktokPersonal_inboxId_key").using(
      "btree",
      table.inboxId.asc().nullsLast(),
    ),
    uniqueIndex("IntegrationTiktokPersonal_tiktokUserId_key").using(
      "btree",
      table.tiktokUserId.asc().nullsLast(),
    ),
  ],
)
