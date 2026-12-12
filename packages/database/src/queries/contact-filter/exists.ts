import { CONTACT_INFO_IDENTITY_CHANNELS } from "@chatbotx.io/utils/contact-identifier"
import { type AnyColumn, type SQL, sql } from "drizzle-orm"
import type { PgTable } from "drizzle-orm/pg-core"
import { contactInboxModel, inboxModel } from "../../schema"
import type { ContactWhere, RawTable, RelationExists } from "./types"

export const existsWhere = (
  buildSelect: (contactId: AnyColumn, table: RawTable) => SQL,
  negate = false,
): ContactWhere => ({
  RAW: (table: RawTable): SQL => {
    const inner = buildSelect(table.id, table)
    return negate ? sql`NOT EXISTS (${inner})` : sql`EXISTS (${inner})`
  },
})

export const joinTableExists =
  (table: PgTable, contactIdColumn: AnyColumn): RelationExists =>
  (predicate, negate = false): ContactWhere =>
    existsWhere(
      (contactId) =>
        predicate
          ? sql`SELECT 1 FROM ${table} WHERE ${contactIdColumn} = ${contactId} AND ${predicate}`
          : sql`SELECT 1 FROM ${table} WHERE ${contactIdColumn} = ${contactId}`,
      negate,
    )

export const contactInboxExists = joinTableExists(
  contactInboxModel,
  contactInboxModel.contactId,
)

/**
 * The contact has a channel identity (`ContactInbox.sourceId`) equal to
 * `sourceId` in one of the workspace's inboxes.
 *
 * An uncorrelated `id = ANY (ARRAY(subselect))` rather than a correlated
 * EXISTS: PostgreSQL cannot build a BitmapOr over an OR that holds a correlated
 * subplan, so an EXISTS arm turns a name or phone keyword into a per-row filter
 * and keeps `Contact_search_trgm_idx` out of the plan. The array is read once,
 * by `ContactInbox_inboxId_sourceId_key`, which is why the lookup is scoped to
 * the workspace's inboxes.
 *
 * Without email-and-phone access, the inboxes of channels whose id IS the
 * phone number or the email address (`CONTACT_INFO_IDENTITY_CHANNELS`) are left
 * out of that scope: matching such an id would confirm who owns a number or an
 * address the caller may not see.
 */
export const contactSourceIdMatches = (
  workspaceId: string,
  sourceId: string,
  canSeeEmailAndPhone: boolean,
): ContactWhere => {
  const channelScope = canSeeEmailAndPhone
    ? sql``
    : sql` AND ${inboxModel.channel} NOT IN (${sql.join(
        CONTACT_INFO_IDENTITY_CHANNELS.map((channel) => sql`${channel}`),
        sql`, `,
      )})`
  return {
    RAW: (table: RawTable): SQL =>
      sql`${table.id} = ANY (ARRAY(SELECT ${contactInboxModel.contactId} FROM ${contactInboxModel} WHERE ${contactInboxModel.sourceId} = ${sourceId} AND ${contactInboxModel.inboxId} IN (SELECT ${inboxModel.id} FROM ${inboxModel} WHERE ${inboxModel.workspaceId} = ${workspaceId}${channelScope})))`,
  }
}
