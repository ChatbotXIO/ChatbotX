import { sql } from "drizzle-orm"
import { jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core"
import type { ContentSet } from "../partials/integration-messenger"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { integrationMessengerModel } from "./integration-messenger"

export const messengerMessageTemplateModel = pgTable(
  "MessengerMessageTemplate",
  {
    ...sharedColumns,
    name: text().notNull(),
    integrationMessengerId: bigintAsString()
      .notNull()
      .references(() => integrationMessengerModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    sourceId: text().notNull(),
    language: text().notNull(),
    category: text().notNull(),
    status: text().notNull(),
    parameterFormat: text().notNull().default("POSITIONAL"),
    components: jsonb().notNull().default(sql`'[]'::jsonb`),
    // The copies' shared fields as `messengerTemplateSignature` computes them:
    // copies with the same name, language and signature share content sets.
    // Written wherever `components` are, so the Content sets list can group in SQL.
    parameterSignature: text(),
    // Named content sets a broadcast prefills for this template; null = none.
    // Local only: Meta never sees them and `syncFromMeta` prunes the keys a
    // changed template no longer has.
    contentSets: jsonb().$type<ContentSet[]>(),
  },
  (table) => [
    uniqueIndex(
      "MessengerMessageTemplate_integrationMessengerId_sourceId_key",
    ).using(
      "btree",
      table.integrationMessengerId.asc().nullsLast(),
      table.sourceId.asc().nullsLast(),
    ),
  ],
)
