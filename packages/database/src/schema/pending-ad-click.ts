import { index, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { type ContactInboxReferral, contactInboxModel } from "./contact-inbox"
import { workspaceModel } from "./workspace"

/**
 * An ad click written before the message that carries it is saved, so a worker
 * that stops between the save and the touch log (`ContactReferralEvent`) does
 * not lose the click: a retry finds the message stored and skips its side
 * effects. Deleted when the touch is logged; a repair job logs the touch of a
 * row left behind. Never read by reports, filters or the contact panel.
 */
export const pendingAdClickModel = pgTable(
  "PendingAdClick",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    contactInboxId: bigintAsString()
      .notNull()
      .references(() => contactInboxModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    // The carrying message's provider id: with the contact inbox it finds the
    // stored message, and it is the touch's event key.
    sourceId: text().notNull(),
    // What the live path hands the touch builder.
    referral: jsonb().$type<ContactInboxReferral>().notNull(),
  },
  (table) => [
    // A retry or a duplicate delivery keeps the first row. Also the lookup the
    // live path deletes by, and the `contactInboxId` foreign key's index.
    uniqueIndex("PendingAdClick_contactInboxId_sourceId_key").on(
      table.contactInboxId,
      table.sourceId,
    ),
    index("PendingAdClick_workspaceId_idx").on(table.workspaceId),
    // The repair job's window read and the expiry delete both walk the rows
    // oldest first by this pair.
    index("PendingAdClick_createdAt_id_idx").on(table.createdAt, table.id),
  ],
)
