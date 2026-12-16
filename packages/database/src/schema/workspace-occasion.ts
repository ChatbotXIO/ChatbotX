import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
} from "drizzle-orm/pg-core"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { workspaceModel } from "./workspace"

/**
 * A date the seller wants posts about, besides the built-in days ("the shop's
 * own dates": an anniversary, a market day). `year` is set for a date that
 * happens once; a row that `repeatsYearly` happens every year on its month and
 * day. The service keeps at most `MAX_OWN_DATES` rows per workspace.
 *
 * Template decision: NOT copied by templates. They are one shop's own dates,
 * which an installing workspace does not share, so no Tools card either.
 */
export const workspaceOccasionModel = pgTable(
  "WorkspaceOccasion",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    name: text().notNull(),
    month: integer().notNull(),
    day: integer().notNull(),
    year: integer(),
    // NO `.default()` on purpose: the repository writes it on every insert.
    repeatsYearly: boolean().notNull(),
  },
  (table) => [
    index("WorkspaceOccasion_workspaceId_idx").on(
      table.workspaceId,
      table.month,
      table.day,
    ),
    check(
      "WorkspaceOccasion_month_check",
      sql`${table.month} BETWEEN 1 AND 12`,
    ),
    check("WorkspaceOccasion_day_check", sql`${table.day} BETWEEN 1 AND 31`),
    // A date that does not repeat must say which year it falls in.
    check(
      "WorkspaceOccasion_year_check",
      sql`${table.repeatsYearly} OR ${table.year} IS NOT NULL`,
    ),
  ],
)
