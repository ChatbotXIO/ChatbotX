import type { PgColumn } from "drizzle-orm/pg-core"
import { inArray, or, type SQL, sql } from "../../client"
import { contactInboxModel } from "../../schema"
import type { ConversionSearchScope } from "./repository"

/**
 * Restricts a working-table column holding a contact inbox id to the inboxes of
 * the given contacts. `undefined` means no restriction; an empty list matches
 * nothing (a search that resolved to no customer must never read everything).
 */
export function contactInboxOfContacts(
  contactInboxId: PgColumn,
  contactIds: string[] | undefined,
): SQL | undefined {
  if (contactIds === undefined) {
    return
  }
  if (contactIds.length === 0) {
    return sql`FALSE`
  }
  return inArray(
    contactInboxId,
    sql`(SELECT ${contactInboxModel.id} FROM ${contactInboxModel} WHERE ${inArray(contactInboxModel.contactId, contactIds)})`,
  )
}

/**
 * The in-flight rows a resolved search names: those of the contacts (through
 * their contact inbox, or directly for an in-store event that carries a
 * `contactId`) and those of the orders. No restriction without a search; a
 * search that resolved to nothing matches nothing.
 */
export function inFlightSearchFilter(
  columns: {
    contactInboxId: PgColumn
    /** Only the working table that links an in-store event to its contact. */
    contactId?: PgColumn
    storeOrderId: PgColumn
  },
  search: ConversionSearchScope | undefined,
): SQL | undefined {
  if (!search) {
    return
  }
  const { contactIds, orderIds } = search
  return (
    or(
      contactIds.length > 0
        ? contactInboxOfContacts(columns.contactInboxId, contactIds)
        : undefined,
      contactIds.length > 0 && columns.contactId
        ? inArray(columns.contactId, contactIds)
        : undefined,
      orderIds.length > 0 ? inArray(columns.storeOrderId, orderIds) : undefined,
    ) ?? sql`FALSE`
  )
}
