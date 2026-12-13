import { type SQL, sql } from "drizzle-orm"

/**
 * The one rule for filling a contact's phone from a channel identity, shared by
 * the live lazy fill (`contactRepository.fillEmptyPhone`), phone adoption and
 * the identity-phone backfill: a phone cleared on purpose is never refilled.
 *
 * `Contact.phoneNumberClearedAt` only covers clears made after it existed, so
 * an older clear is recognised by its traces: a member clear writes `''` (only
 * a phone that is NULL qualifies) and a phone `ContactInfoCapture` row proves
 * the contact once had a phone (probed through `ContactInfoCapture_contact_idx`
 * on workspaceId, contactId).
 *
 * `alias` is the SQL name of the `Contact` row being updated (`Contact` in a
 * plain UPDATE, or the alias given in `UPDATE "Contact" c`).
 */
export const phoneAutoFillableSql = (alias: string): SQL => {
  const contact = sql.raw(`"${alias}"`)
  return sql`(
    ${contact}."phoneNumber" IS NULL
    AND ${contact}."phoneNumberClearedAt" IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM "ContactInfoCapture" cap
      WHERE cap."workspaceId" = ${contact}."workspaceId"
        AND cap."contactId" = ${contact}.id
        AND cap."infoType" = 'phone'
    )
  )`
}
