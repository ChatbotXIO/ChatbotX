import type { EncryptedData } from "@chatbotx.io/encryption"
import { sql } from "drizzle-orm"
import {
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import type { IntegrationType } from "../partials/integration"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { userModel } from "./auth-user"
import { connectionModel } from "./connection"
import { workspaceModel } from "./workspace"
import { workspaceApiTokenModel } from "./workspace-api-token"

/**
 * A standing link that offers several channels at once. It never connects
 * anything itself: every Connect click mints a single-use `ConnectLink` child
 * (`ConnectLink.bundleId`). Only the hash of the bearer token is searchable;
 * the plaintext is kept encrypted so Settings can show the URL again, and is
 * cleared when the link is turned off or expires.
 */
export const connectLinkBundleModel = pgTable(
  "ConnectLinkBundle",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    name: text().notNull(),
    // Non-empty, deduplicated; validated in the service. No DB enum, so a new
    // channel needs no migration.
    providers: text().$type<IntegrationType>().array().notNull(),
    tokenHash: text().notNull(),
    // `{ token }`, AAD `connectLinkBundleTokenAad`. Null once turned off or expired.
    tokenEncrypted: jsonb().$type<EncryptedData>(),
    // Null = until turned off.
    expiresAt: timestamp(timestampConfig),
    revokedAt: timestamp(timestampConfig),
    lastOpenedAt: timestamp(timestampConfig),
    // Compare-and-set counter of edits and token rotations. `lastOpenedAt`
    // writes touch neither this nor `updatedAt`.
    revision: integer().notNull().default(1),
    issuerUserId: bigintAsString().references(() => userModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    issuerTokenId: bigintAsString().references(
      () => workspaceApiTokenModel.id,
      {
        onDelete: "set null",
        onUpdate: "cascade",
      },
    ),
    // Account-credential ids are synthetic, hence plain text.
    issuerCredentialId: text(),
  },
  (table) => [
    // Also the target of the composite foreign keys of the child tables.
    uniqueIndex("ConnectLinkBundle_workspaceId_id_key").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
      table.id.asc().nullsLast(),
    ),
    uniqueIndex("ConnectLinkBundle_tokenHash_key").using(
      "btree",
      table.tokenHash.asc().nullsLast(),
    ),
    index("ConnectLinkBundle_issuerUserId_idx")
      .using("btree", table.issuerUserId.asc().nullsLast())
      .where(sql`${table.issuerUserId} IS NOT NULL`),
    index("ConnectLinkBundle_issuerTokenId_idx")
      .using("btree", table.issuerTokenId.asc().nullsLast())
      .where(sql`${table.issuerTokenId} IS NOT NULL`),
    index("ConnectLinkBundle_issuerCredentialId_idx")
      .using("btree", table.issuerCredentialId.asc().nullsLast())
      .where(sql`${table.issuerCredentialId} IS NOT NULL`),
    // The sweep. Purging finished links reads them by `revokedAt` (turned off)
    // or `expiresAt` (expired); clearing the token of an expired link has its
    // own index that shrinks to nothing once every token is cleared.
    index("ConnectLinkBundle_expiresAt_idx")
      .using("btree", table.expiresAt.asc().nullsLast())
      .where(sql`${table.expiresAt} IS NOT NULL`),
    index("ConnectLinkBundle_revokedAt_idx")
      .using("btree", table.revokedAt.asc().nullsLast())
      .where(sql`${table.revokedAt} IS NOT NULL`),
    index("ConnectLinkBundle_expiredToken_idx")
      .using("btree", table.expiresAt.asc().nullsLast())
      .where(
        sql`${table.tokenEncrypted} IS NOT NULL AND ${table.revokedAt} IS NULL AND ${table.expiresAt} IS NOT NULL`,
      ),
  ],
)

/**
 * One external account connected through a bundle. Written in the same
 * transaction as its `Connection`; "connected" is read by joining the live
 * Connection, so a disconnected account stops counting without a write here.
 */
export const connectLinkBundleAccountModel = pgTable(
  "ConnectLinkBundleAccount",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    bundleId: bigintAsString().notNull(),
    provider: text().$type<IntegrationType>().notNull(),
    connectionId: bigintAsString()
      .notNull()
      .references(() => connectionModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
  },
  (table) => [
    foreignKey({
      name: "ConnectLinkBundleAccount_workspaceId_bundleId_fkey",
      columns: [table.workspaceId, table.bundleId],
      foreignColumns: [
        connectLinkBundleModel.workspaceId,
        connectLinkBundleModel.id,
      ],
    })
      .onDelete("cascade")
      .onUpdate("cascade"),
    uniqueIndex("ConnectLinkBundleAccount_bundle_connection_key").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
      table.bundleId.asc().nullsLast(),
      table.connectionId.asc().nullsLast(),
    ),
    // Keyset listing of a bundle's accounts; also the leading index of the composite FK.
    index("ConnectLinkBundleAccount_bundle_id_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
      table.bundleId.asc().nullsLast(),
      table.id.desc().nullsLast(),
    ),
    index("ConnectLinkBundleAccount_connectionId_idx").using(
      "btree",
      table.connectionId.asc().nullsLast(),
    ),
  ],
)
