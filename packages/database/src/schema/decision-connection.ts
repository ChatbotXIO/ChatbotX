import type { EncryptedData } from "@chatbotx.io/encryption"
import { sql } from "drizzle-orm"
import {
  check,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  type DecisionConnectionStatus,
  type DecisionConnectionTestStatus,
  type DecisionCredentialSource,
  type DecisionProviderKind,
  decisionConnectionStatuses,
  decisionConnectionTestStatuses,
  decisionCredentialSources,
  decisionProviderKinds,
} from "../partials/decision"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { workspaceModel } from "./workspace"

export const decisionProviderKind = pgEnum(
  "DecisionProviderKind",
  decisionProviderKinds.options as [
    DecisionProviderKind,
    ...DecisionProviderKind[],
  ],
)

export const decisionConnectionStatus = pgEnum(
  "DecisionConnectionStatus",
  decisionConnectionStatuses.options as [
    DecisionConnectionStatus,
    ...DecisionConnectionStatus[],
  ],
)

export const decisionCredentialSource = pgEnum(
  "DecisionCredentialSource",
  decisionCredentialSources.options as [
    DecisionCredentialSource,
    ...DecisionCredentialSource[],
  ],
)

export const decisionConnectionTestStatus = pgEnum(
  "DecisionConnectionTestStatus",
  decisionConnectionTestStatuses.options as [
    DecisionConnectionTestStatus,
    ...DecisionConnectionTestStatus[],
  ],
)

/**
 * A workspace-owned, write-only credentialed Decision provider connection.
 * `credential` is always an AES-GCM envelope; services are responsible for
 * encryption/decryption and must never expose it in a DTO.
 */
export const decisionConnectionModel = pgTable(
  "DecisionConnection",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    name: text().notNull(),
    providerKind: decisionProviderKind().notNull(),
    // TypeSafe Direct has a provider-owned fixed endpoint. Compatible
    // connections persist their canonical, SSRF-validated HTTPS endpoint.
    endpoint: text(),
    credentialSource: decisionCredentialSource().notNull().default("workspace"),
    credential: jsonb().$type<EncryptedData>(),
    modelCatalog: jsonb().$type<string[]>().notNull(),
    defaultModel: text(),
    status: decisionConnectionStatus().notNull().default("enabled"),
    lastTestStatus: decisionConnectionTestStatus(),
    lastTestedAt: timestamp(timestampConfig),
  },
  (table) => [
    index("DecisionConnection_workspaceId_idx").on(table.workspaceId),
    uniqueIndex("DecisionConnection_workspaceId_name_key").on(
      table.workspaceId,
      table.name,
    ),
    check(
      "DecisionConnection_credential_source_check",
      sql`(${table.credentialSource} = 'workspace' AND ${table.credential} IS NOT NULL) OR (${table.credentialSource} = 'platform' AND ${table.credential} IS NULL AND ${table.providerKind} = 'typesafe' AND ${table.endpoint} IS NULL)`,
    ),
  ],
)
