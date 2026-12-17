import {
  boolean,
  index,
  integer,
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
 * A personal Zalo account connected by QR scan (Zalo Web session). `auth`
 * holds the session encrypted (`integrations/zalo-personal/src/lib/session.ts`),
 * never in clear. The connection state (connected / needs a new scan) lives
 * on the mirrored `Connection` row; this row keeps the account's profile and
 * why its message listener last stopped.
 */
export const integrationZaloPersonalModel = pgTable(
  "IntegrationZaloPersonal",
  {
    ...sharedColumns,
    auth: jsonb().$type<{ [x: string]: unknown }>().notNull(),
    /** The account's own Zalo uid. One workspace per account. */
    zaloUserId: text().notNull(),
    name: text().notNull(),
    avatar: text(),
    phoneNumber: text(),
    /** Why the listener last stopped; cleared when it connects again. */
    lastError: text(),
    lastConnectedAt: timestamp(timestampConfig),
    /**
     * When every proxy of the channel is dead (`lastError: proxy_unreachable`),
     * test them again every this many minutes and resume on the first that
     * answers. Null: never; the channel waits for the user.
     */
    proxyRetryMinutes: integer().default(15),
    /** Old message sync is on (a `CoexistSyncRun` with channel `zaloPersonal`). */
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
    index("IntegrationZaloPersonal_workspaceId_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
    uniqueIndex("IntegrationZaloPersonal_inboxId_key").using(
      "btree",
      table.inboxId.asc().nullsLast(),
    ),
    uniqueIndex("IntegrationZaloPersonal_zaloUserId_key").using(
      "btree",
      table.zaloUserId.asc().nullsLast(),
    ),
  ],
)
