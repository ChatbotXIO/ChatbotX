import { type DatabaseClient, sql } from "../../client"
import { adsLeadExportRepository } from "./exports"
import { adsLeadSignalRepository } from "./signals"

type LeadIdentityKey = { network: string; leadgenId: string }

const bigintArray = (ids: readonly string[]) =>
  sql`ARRAY[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::bigint[]`

const textArray = (values: readonly string[]) =>
  sql`ARRAY[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::text[]`

/**
 * Lead identities (`network`, network lead id) a set of contacts is linked to: the identity
 * table first, then the lead rows themselves by `contactId` (a lead linked before the identity
 * table existed has no identity row yet). A lead row's workspace is its own, or its
 * automation's while the backfill has not filled it.
 */
const findIdentitiesOfContacts = async (
  input: { workspaceId: string; contactIds: string[] },
  tx: DatabaseClient,
): Promise<LeadIdentityKey[]> => {
  const result = await tx.execute<LeadIdentityKey>(sql`
    SELECT "network", "leadgenId" FROM "AdsLeadIdentity"
    WHERE "workspaceId" = ${input.workspaceId}::bigint
      AND "contactId" = ANY(${bigintArray(input.contactIds)})
    UNION
    SELECT lead."network", lead."leadgenId"
    FROM "FacebookLeadAdsLead" AS lead
    LEFT JOIN "FacebookLeadAdsAutomation" AS automation ON automation."id" = lead."automationId"
    WHERE lead."contactId" = ANY(${bigintArray(input.contactIds)})
      AND COALESCE(lead."workspaceId", automation."workspaceId") = ${input.workspaceId}::bigint
  `)
  return result.rows
}

/**
 * The lead side of deleting contacts. For every lead identity the contacts are linked to it
 * writes the tombstone (so the network redelivering the lead stores nothing), scrubs the
 * personal data of every row with that identity (a duplicate linked to another contact
 * included) and drops the identity links of the deleted contacts. Idempotent. Runs inside the
 * contact-deletion transaction, behind the contacts' row locks, before the contacts go.
 */
export const adsLeadErasureRepository = {
  async eraseForContacts(
    input: { workspaceId: string; contactIds: string[] },
    tx: DatabaseClient,
  ): Promise<number> {
    const contactIds = Array.from(new Set(input.contactIds))
    if (contactIds.length === 0) {
      return 0
    }
    const identities = await findIdentitiesOfContacts(
      { workspaceId: input.workspaceId, contactIds },
      tx,
    )
    if (identities.length > 0) {
      // The identity lock an insert takes before it checks the tombstone, taken here in a fixed
      // order before the tombstone is written and the rows are scrubbed: an insert that raced
      // this erasure has either committed (and is scrubbed below) or sees the tombstone.
      identities.sort(
        (left, right) =>
          left.network.localeCompare(right.network) ||
          left.leadgenId.localeCompare(right.leadgenId),
      )
      const networks = textArray(identities.map(({ network }) => network))
      const leadgenIds = textArray(identities.map(({ leadgenId }) => leadgenId))
      await tx.execute<Record<string, unknown>>(sql`
        SELECT pg_advisory_xact_lock(public.ads_lead_identity_lock_key(key."network", key."leadgenId"))
        FROM unnest(${networks}, ${leadgenIds}) WITH ORDINALITY AS key("network", "leadgenId", "position")
        ORDER BY key."position"
      `)
      await tx.execute(sql`
        INSERT INTO "AdsLeadErasure" ("workspaceId", "network", "leadgenId")
        SELECT ${input.workspaceId}::bigint, key."network", key."leadgenId"
        FROM unnest(${networks}, ${leadgenIds}) AS key("network", "leadgenId")
        ON CONFLICT DO NOTHING
      `)
      await tx.execute(sql`
        UPDATE "FacebookLeadAdsLead" AS lead
        SET "answers" = NULL, "consent" = NULL, "clickId" = NULL, "erasedAt" = now(), "updatedAt" = now(),
            "closedAt" = CASE WHEN lead."source" = 'conversation' THEN COALESCE(lead."closedAt", now()) ELSE lead."closedAt" END
        FROM unnest(${networks}, ${leadgenIds}) AS key("network", "leadgenId")
        WHERE lead."leadgenId" = key."leadgenId"
          AND lead."network" = key."network"
          AND COALESCE(
            lead."workspaceId",
            (SELECT automation."workspaceId" FROM "FacebookLeadAdsAutomation" AS automation
             WHERE automation."id" = lead."automationId")
          ) = ${input.workspaceId}::bigint
      `)
      await adsLeadSignalRepository.scrubForLeads(
        sql`SELECT lead."id" FROM "FacebookLeadAdsLead" AS lead
          JOIN unnest(${networks}, ${leadgenIds}) AS key("network", "leadgenId")
            ON lead."leadgenId" = key."leadgenId" AND lead."network" = key."network"
          WHERE lead."workspaceId" = ${input.workspaceId}::bigint`,
        tx,
      )
    }
    if (identities.length > 0) {
      // A file exported earlier may hold the erased answers: it must not be offered again.
      await adsLeadExportRepository.invalidateForErasure(
        { workspaceId: input.workspaceId, since: null },
        tx,
      )
    }
    await tx.execute(sql`
      DELETE FROM "AdsLeadIdentity"
      WHERE "workspaceId" = ${input.workspaceId}::bigint
        AND "contactId" = ANY(${bigintArray(contactIds)})
    `)
    return identities.length
  },
}
