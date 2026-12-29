import { sql } from "drizzle-orm"
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  type ConnectLinkPurpose,
  connectLinkPurposes,
} from "../partials/connect-link"
import type { IntegrationType } from "../partials/integration"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { userModel } from "./auth-user"
import { connectLinkBundleModel } from "./connect-link-bundle"
import { workspaceModel } from "./workspace"
import { workspaceApiTokenModel } from "./workspace-api-token"

/**
 * Durable, shareable invitation to authorize ONE provider and ONE external
 * account into a workspace (or to reconnect an existing integration).
 * Only the hash of the 32-byte token is stored.
 */
export const connectLinkModel = pgTable(
  "ConnectLink",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    provider: text().$type<IntegrationType>().notNull(),
    purpose: text().$type<ConnectLinkPurpose>().notNull().default("connect"),
    // Immutable intent: deliberately no FK, so deleting the target never
    // silently turns a reconnect link into a fresh connect link.
    reconnectConnectionId: text(),
    tokenHash: text().notNull(),
    tokenPrefix: text().notNull(),
    expiresAt: timestamp(timestampConfig).notNull(),
    revokedAt: timestamp(timestampConfig),
    consumedAt: timestamp(timestampConfig),
    // The ConnectSession currently bound to this link (no FK: avoids a cycle).
    activeSessionId: text(),
    // SHA-256 of the random nonce held by the browser that started the active
    // session. Only that browser may continue it; never the link token itself.
    activeBrowserNonceHash: text(),
    // Attribution. Account-credential ids are synthetic, hence plain text.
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
    issuerCredentialId: text(),
    // Set on a single-use attempt minted by a standing `ConnectLinkBundle`.
    // The composite FK keeps the child in its bundle's workspace; MATCH SIMPLE
    // skips it while `bundleId` is NULL.
    bundleId: bigintAsString(),
    // SHA-256 of a per-card attempt token (see the service): replaying a start
    // returns the same child. Unique per bundle; the provider must match.
    bundleAttemptTokenHash: text(),
    // Completion result, persisted at commit.
    resultConnectionId: text(),
    resultInboxId: text(),
    resultExternalAccountId: text(),
    // HTTPS callback; secret encrypted at rest.
    callbackUrl: text(),
    callbackSecretEncrypted: jsonb(),
    // Durable single-shot expiry marker (callback emitted once).
    expiredRecordedAt: timestamp(timestampConfig),
    // Callback delivery state. The terminal event (connected or expired) is
    // made durable by setting `callbackNextAttemptAt` in the same write that
    // consumes / expires the link; the scanner drives retries from here.
    callbackNextAttemptAt: timestamp(timestampConfig),
    callbackAttempts: integer().notNull().default(0),
    callbackDeliveredAt: timestamp(timestampConfig),
    callbackGaveUpAt: timestamp(timestampConfig),
    // Short fixed code for the latest failed attempt (never a response body);
    // null while no attempt failed or once delivered.
    callbackLastError: text(),
  },
  (table) => [
    foreignKey({
      name: "ConnectLink_workspaceId_bundleId_fkey",
      columns: [table.workspaceId, table.bundleId],
      foreignColumns: [
        connectLinkBundleModel.workspaceId,
        connectLinkBundleModel.id,
      ],
    })
      .onDelete("cascade")
      .onUpdate("cascade"),
    index("ConnectLink_workspaceId_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
    index("ConnectLink_issuerUserId_idx").using(
      "btree",
      table.issuerUserId.asc().nullsLast(),
    ),
    index("ConnectLink_issuerTokenId_idx").using(
      "btree",
      table.issuerTokenId.asc().nullsLast(),
    ),
    index("ConnectLink_expiresAt_idx").using(
      "btree",
      table.expiresAt.asc().nullsLast(),
    ),
    uniqueIndex("ConnectLink_tokenHash_key").using(
      "btree",
      table.tokenHash.asc().nullsLast(),
    ),
    // Leading index of the composite FK (cascade lookups on bundle delete).
    index("ConnectLink_workspaceId_bundleId_idx")
      .using(
        "btree",
        table.workspaceId.asc().nullsLast(),
        table.bundleId.asc().nullsLast(),
      )
      .where(sql`${table.bundleId} IS NOT NULL`),
    // Counting a bundle's occupied slots and revoking its unfinished children
    // on untick / turn off: a range on `expiresAt` skips the expired ones.
    index("ConnectLink_bundle_unfinished_idx")
      .using(
        "btree",
        table.workspaceId.asc().nullsLast(),
        table.bundleId.asc().nullsLast(),
        table.expiresAt.asc().nullsLast(),
      )
      .where(
        sql`${table.bundleId} IS NOT NULL AND ${table.consumedAt} IS NULL AND ${table.revokedAt} IS NULL AND ${table.expiredRecordedAt} IS NULL`,
      ),
    // The per-minute expiry sweep walks only single-account links that still
    // owe an outcome; the standing links' many attempts must not be in its way.
    index("ConnectLink_legacy_unrecorded_expiry_idx")
      .using("btree", table.expiresAt.asc().nullsLast())
      .where(
        sql`${table.bundleId} IS NULL AND ${table.expiredRecordedAt} IS NULL AND ${table.consumedAt} IS NULL AND ${table.revokedAt} IS NULL`,
      ),
    uniqueIndex("ConnectLink_bundleId_attemptTokenHash_key")
      .using(
        "btree",
        table.bundleId.asc().nullsLast(),
        table.bundleAttemptTokenHash.asc().nullsLast(),
      )
      .where(sql`${table.bundleAttemptTokenHash} IS NOT NULL`),
    check(
      "ConnectLink_attempt_requires_bundle_check",
      sql`${table.bundleAttemptTokenHash} IS NULL OR ${table.bundleId} IS NOT NULL`,
    ),
    index("ConnectLink_callbackNextAttemptAt_idx")
      .using("btree", table.callbackNextAttemptAt.asc().nullsLast())
      .where(
        sql`${table.callbackDeliveredAt} IS NULL AND ${table.callbackGaveUpAt} IS NULL`,
      ),
    check(
      "ConnectLink_purpose_check",
      sql`${table.purpose} IN (${sql.join(
        connectLinkPurposes.options.map((purpose) => sql`${purpose}`),
        sql`, `,
      )})`,
    ),
    check(
      "ConnectLink_reconnect_requires_target_check",
      sql`${table.purpose} <> 'reconnect' OR ${table.reconnectConnectionId} IS NOT NULL`,
    ),
    // A link ends in exactly one terminal state, and a consumed link always
    // records the connection it produced.
    check(
      "ConnectLink_single_terminal_state_check",
      sql`${table.revokedAt} IS NULL OR ${table.consumedAt} IS NULL`,
    ),
    check(
      "ConnectLink_consumed_has_result_check",
      sql`${table.consumedAt} IS NULL OR ${table.resultConnectionId} IS NOT NULL`,
    ),
  ],
)
