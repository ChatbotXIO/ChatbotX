import { index, pgTable, text, timestamp, unique } from "drizzle-orm/pg-core"
import type { AccountApiTokenScope } from "../partials/account-api-token"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { userModel } from "./auth-user"
import { workspaceApiTokenPermission } from "./workspace-api-token"

/**
 * Account-wide API token (`cbx_acc_<random>`): one credential that spans every
 * workspace the user owns, so an agency can provision workspaces and mint
 * connect links without a click-created token per client. Only the SHA-256
 * digest is stored; the plaintext is shown once.
 *
 * `scopes` is an explicit allow-list (never NULL) — see
 * `accountApiTokenScopes`. Acting inside a workspace additionally requires
 * `x-workspace-id`, ownership of that workspace and the matching scope.
 */
export const accountApiTokenModel = pgTable(
  "AccountApiToken",
  {
    ...sharedColumns,
    userId: bigintAsString()
      .notNull()
      .references(() => userModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    name: text().notNull(),
    permission: workspaceApiTokenPermission().notNull(),
    tokenHash: text().notNull(),
    tokenPrefix: text().notNull(),
    scopes: text().$type<AccountApiTokenScope>().array().notNull(),
    lastUsedAt: timestamp(timestampConfig),
    expiresAt: timestamp(timestampConfig),
  },
  (table) => [
    unique("AccountApiToken_tokenHash_key").on(table.tokenHash),
    index("AccountApiToken_userId_idx").on(table.userId),
  ],
)
