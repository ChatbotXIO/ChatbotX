import {
  index,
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
 * A one-use link that lets someone outside the workspace add their Facebook
 * account as a comment helper of one Messenger page, without a ChatbotX login.
 *
 * Only the SHA-256 of the link token is stored. A link works once, for one
 * day, until revoked; `usedAt` is set in the same transaction that stores the
 * helper account.
 */
export const facebookPageHelperInviteModel = pgTable(
  "FacebookPageHelperInvite",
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
    tokenHash: text().notNull(),
    expiresAt: timestamp(timestampConfig).notNull(),
    usedAt: timestamp(timestampConfig),
    revokedAt: timestamp(timestampConfig),
    usedByFacebookUserId: text(),
  },
  (table) => [
    uniqueIndex("FacebookPageHelperInvite_tokenHash_key").on(table.tokenHash),
    index("FacebookPageHelperInvite_workspaceId_idx").on(table.workspaceId),
    index("FacebookPageHelperInvite_inboxId_idx").on(table.inboxId),
  ],
)
