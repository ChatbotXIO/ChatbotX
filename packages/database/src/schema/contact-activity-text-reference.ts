import { createId } from "@chatbotx.io/utils"
import { sql } from "drizzle-orm"
import {
  check,
  index,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import { contactActivityTextReferenceTypes } from "../partials/contact-activity"
import { bigintAsString } from "../partials/shared"
import { contactActivityReferenceTypeEnum } from "./contact-activity"

// Built from the registry's own enum literals, never from request input.
const textReferenceTypesCondition = sql.raw(
  `"referenceType" IN (${contactActivityTextReferenceTypes.options
    .map((type) => `'${type}'`)
    .join(", ")})`,
)

// Dictionary of the text a `ContactActivity.referenceId` stands for (a page URL
// or a campaign parameter), because that column is numeric. Partitioned by
// HASH(workspaceId) in its migration (32 partitions), with no FKs, like
// ContactActivity: workspace purge removes rows explicitly. Rows are only ever
// inserted; the unique index is the dedupe key and the primary key lets a
// partition be split later without changing it.
export const contactActivityTextReferenceModel = pgTable(
  "ContactActivityTextReference",
  {
    id: bigintAsString()
      .$defaultFn(() => createId())
      .notNull(),
    workspaceId: bigintAsString().notNull(),
    referenceType: contactActivityReferenceTypeEnum().notNull(),
    value: text().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.id],
      name: "ContactActivityTextReference_pkey",
    }),
    uniqueIndex("ContactActivityTextReference_value_key").on(
      table.workspaceId,
      table.referenceType,
      table.value,
    ),
    // Keyset listing by id.
    index("ContactActivityTextReference_type_id_idx").on(
      table.workspaceId,
      table.referenceType,
      table.id,
    ),
    // Anchored-prefix search on the value.
    index("ContactActivityTextReference_value_prefix_idx").on(
      table.workspaceId,
      table.referenceType,
      table.value.op("text_pattern_ops"),
      table.id,
    ),
    check(
      "ContactActivityTextReference_referenceType_check",
      textReferenceTypesCondition,
    ),
  ],
)
