import type { EncryptedData } from "@chatbotx.io/encryption"
import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import type { FacebookPageHelperAccountStatus } from "../partials/facebook-page-helper-account"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { inboxModel } from "./inbox"
import { workspaceModel } from "./workspace"

/**
 * A helper Facebook account of one connected Messenger page: its page access
 * token answers and likes comments in place of the page admin's token, so the
 * admin account takes less of Facebook's scrutiny.
 *
 * `auth` holds the `encryptUtils.encryptObject`-wrapped page access token the
 * helper user's own login returned for this page (never the user token).
 * Rows are per page (`inboxId`), at most `FACEBOOK_PAGE_HELPER_ACCOUNT_LIMIT`.
 */
export const facebookPageHelperAccountModel = pgTable(
  "FacebookPageHelperAccount",
  {
    ...sharedColumns,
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
    pageId: text().notNull(),
    facebookUserId: text().notNull(),
    facebookUserName: text().notNull(),
    auth: jsonb().$type<EncryptedData>().notNull(),
    // Nullable: a page token from a long-lived user token may not expire.
    tokenExpiresAt: timestamp(timestampConfig),
    status: text()
      .$type<FacebookPageHelperAccountStatus>()
      .default("active")
      .notNull(),
    cooldownUntil: timestamp(timestampConfig),
    lastError: text(),
    lastUsedAt: timestamp(timestampConfig),
    useCount: integer().default(0).notNull(),
  },
  (table) => [
    index("FacebookPageHelperAccount_workspaceId_idx").on(table.workspaceId),
    // Leading `inboxId` also serves the inbox FK and the rotation pick.
    uniqueIndex("FacebookPageHelperAccount_inboxId_facebookUserId_key").on(
      table.inboxId,
      table.facebookUserId,
    ),
  ],
)
