import { sql } from "drizzle-orm"
import {
  check,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import type { PlatformAiCapability } from "../partials/platform-ai-policy"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { platformAiCredentialModel } from "./platform-ai-credential"

/**
 * Which models a `PlatformAiCredential` may serve and the fixed bot-message
 * deduction per provider call. A row means enabled; no row means the
 * (model, capability) is unavailable through that key. Replaced as a whole per
 * credential (`replaceInTx`). `capability` is `text` + CHECK, not a
 * PG enum, so a new capability only edits the CHECK; `model` is `text` so a
 * new model needs no migration.
 */
export const platformAiModelPolicyModel = pgTable(
  "PlatformAiModelPolicy",
  {
    ...sharedColumns,
    credentialId: bigintAsString()
      .notNull()
      .references(() => platformAiCredentialModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    model: text().notNull(),
    capability: text().$type<PlatformAiCapability>().notNull(),
    deductionMessages: integer().notNull(),
  },
  (table) => [
    index("PlatformAiModelPolicy_credentialId_idx").using(
      "btree",
      table.credentialId.asc().nullsLast(),
    ),
    uniqueIndex("PlatformAiModelPolicy_credentialId_model_capability_key").on(
      table.credentialId,
      table.model,
      table.capability,
    ),
    check(
      "PlatformAiModelPolicy_capability_check",
      sql`${table.capability} IN ('chat', 'imageGenerate', 'imageEdit', 'speechToText', 'textToSpeech', 'embedding', 'routerEvaluation', 'imageSegment')`,
    ),
    check(
      "PlatformAiModelPolicy_deduction_check",
      sql`${table.deductionMessages} >= 0 AND (${table.capability} = 'embedding' OR ${table.deductionMessages} >= 1)`,
    ),
  ],
)
