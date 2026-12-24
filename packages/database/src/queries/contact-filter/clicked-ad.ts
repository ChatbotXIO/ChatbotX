import { type SQL, sql } from "drizzle-orm"
import { clickedAdSelectorSchema } from "../../partials/clicked-ad-selector"
import {
  contactInboxModel,
  contactReferralEventAdKeySql,
  contactReferralEventModel,
} from "../../schema"
import type { ContactWhere, RawTable } from "./types"

// A selector that cannot be evaluated must fail CLOSED: `{}` would drop the
// condition from an AND group and widen the audience.
const matchesNobody: ContactWhere = { RAW: () => sql`FALSE` }

/**
 * `adKeys` (the stored keys of one ad) win over `adKey`; `= ANY(array)` on the
 * index's own key expression keeps `ContactReferralEvent_clicked_ad_idx`.
 */
const adKeyPredicate = (
  adKeySql: SQL,
  adKey: string | null,
  adKeys: readonly string[] | undefined,
): SQL => {
  if (adKeys) {
    return sql`${adKeySql} = ANY(ARRAY[${sql.join(
      [...new Set(adKeys)].map((key) => sql`${key}`),
      sql`, `,
    )}]::text[])`
  }
  return adKey === null ? sql`${adKeySql} IS NULL` : sql`${adKeySql} = ${adKey}`
}

/**
 * Contacts with ONE ad click (`ContactReferralEvent`, type `ad`) that meets
 * every constraint of the selector at once: network, ad key (or unknown ad),
 * the campaign the click carried, time range, channel and inboxes. An uncorrelated `IN`, so the matching
 * clicks are read first through `ContactReferralEvent_clicked_ad_idx` (the key
 * expression is the index's, verbatim) instead of probing every contact.
 * Inboxes are matched through the click's own contact inbox, which belongs to
 * the click's workspace.
 */
export const buildClickedAdSelectorWhere = (
  selector: unknown,
  workspaceId: string | undefined,
): ContactWhere => {
  const parsed = clickedAdSelectorSchema.safeParse(selector)
  if (!(parsed.success && workspaceId)) {
    return matchesNobody
  }
  const { network, adKey, adKeys, campaignId, from, to, channel, inboxIds } =
    parsed.data
  // Read here, not at import: tests that mock part of the schema still load this module.
  const event = contactReferralEventModel
  const adKeySql = contactReferralEventAdKeySql(event)
  const predicates: SQL[] = [
    sql`${event.workspaceId} = ${workspaceId}`,
    sql`${event.type} = 'ad'`,
    sql`${event.provider} = ${network}`,
    adKeyPredicate(adKeySql, adKey, adKeys),
    sql`${event.occurredAt} >= ${from}::timestamptz`,
    sql`${event.occurredAt} < ${to}::timestamptz`,
  ]
  // Not in the index: it filters the clicks the index found by key and time.
  if (campaignId === null) {
    predicates.push(sql`${event.campaignId} IS NULL`)
  } else if (campaignId !== undefined) {
    predicates.push(sql`${event.campaignId} = ${campaignId}`)
  }
  if (channel) {
    predicates.push(sql`${event.channel} = ${channel}`)
  }
  if (inboxIds) {
    const ids = [...new Set(inboxIds)]
    predicates.push(
      sql`EXISTS (SELECT 1 FROM ${contactInboxModel} WHERE ${contactInboxModel.id} = ${event.contactInboxId} AND ${contactInboxModel.inboxId} = ANY(ARRAY[${sql.join(
        ids.map((id) => sql`${id}::bigint`),
        sql`, `,
      )}]::bigint[]))`,
    )
  }
  return {
    RAW: (table: RawTable): SQL =>
      sql`${table.id} IN (SELECT ${event.contactId} FROM ${event} WHERE ${sql.join(predicates, sql` AND `)})`,
  }
}
