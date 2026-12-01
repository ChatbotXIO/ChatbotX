import { sql } from "drizzle-orm"
import {
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import type {
  ExternalAgentConnectorErrorCode,
  ExternalAgentConnectorStatus,
  ExternalAgentDataScope,
  ExternalAgentProvider,
} from "../partials/external-agent"
import {
  externalAgentConnectorStatuses,
  externalAgentProviders,
} from "../partials/external-agent"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { inboxModel } from "./inbox"
import { workspaceModel } from "./workspace"

export const externalAgentProvider = pgEnum(
  "ExternalAgentProvider",
  externalAgentProviders.options as [string, ...string[]],
)

export const externalAgentConnectorStatus = pgEnum(
  "ExternalAgentConnectorStatus",
  externalAgentConnectorStatuses.options as [string, ...string[]],
)

// A credential ChatbotX issues to an outside AI so it can read workspace data
// (Meta Business Agent reads the store catalog). Only the SHA-256 digest of the
// token is stored. Every status change is a compare-and-set on
// `(id, status, attemptRevision)`, so concurrent connects/revokes cannot both win.
//
// `inboxId` NULL = a workspace-level provider (none yet): one row per
// `(provider, inboxId)` or, without an inbox, one per `(provider, workspaceId)`.
export const externalAgentConnectorModel = pgTable(
  "ExternalAgentConnector",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    inboxId: bigintAsString().references(() => inboxModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    }),
    provider: externalAgentProvider().$type<ExternalAgentProvider>().notNull(),
    // Kept until the provider-side delete succeeds.
    externalConnectorId: text(),
    // Plain `text[]`, no DB default: every insert writes it explicitly.
    dataScopes: text().$type<ExternalAgentDataScope>().array().notNull(),
    tokenHash: text().notNull(),
    // First 12 display characters of the plaintext token.
    tokenPrefix: text().notNull(),
    status: externalAgentConnectorStatus()
      .$type<ExternalAgentConnectorStatus>()
      .notNull(),
    attemptRevision: integer().notNull(),
    connectedAt: timestamp(timestampConfig),
    lastVerifiedAt: timestamp(timestampConfig),
    lastFailedAt: timestamp(timestampConfig),
    lastErrorCode: text().$type<ExternalAgentConnectorErrorCode>(),
  },
  (table) => [
    unique("ExternalAgentConnector_tokenHash_key").on(table.tokenHash),
    uniqueIndex("ExternalAgentConnector_provider_inboxId_key")
      .on(table.provider, table.inboxId)
      .where(sql`${table.inboxId} IS NOT NULL`),
    uniqueIndex("ExternalAgentConnector_provider_workspaceId_key")
      .on(table.provider, table.workspaceId)
      .where(sql`${table.inboxId} IS NULL`),
    index("ExternalAgentConnector_workspaceId_idx").on(table.workspaceId),
    index("ExternalAgentConnector_inboxId_idx").on(table.inboxId),
  ],
)
