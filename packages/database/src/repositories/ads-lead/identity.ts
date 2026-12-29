import { type DatabaseClient, sql } from "../../client"

/** Who a lead is across engines and automations: one row per person-and-lead in a workspace. */
export type LeadIdentity = {
  workspaceId: string
  network: string
  leadgenId: string
}

/** The lead was erased (its contact was deleted): nothing may be stored or created for it again. */
export class AdsLeadErasedError extends Error {
  constructor() {
    super("ads lead identity was erased")
    this.name = "AdsLeadErasedError"
  }
}

/** The lease a receipt was processed under is gone (expired and taken over): the holder must stop without writing. */
export class AdsLeadLeaseLostError extends Error {
  constructor() {
    super("ads lead processing lease was lost")
    this.name = "AdsLeadLeaseLostError"
  }
}

/**
 * The identity advisory lock, held until the transaction ends. The erasure takes it before it
 * writes a tombstone, so whoever holds it either commits before the erasure (and is scrubbed by
 * it) or sees the tombstone. Always taken after the rollout row and after any contact row lock.
 */
export const lockLeadIdentity = async (
  identity: Pick<LeadIdentity, "network" | "leadgenId">,
  tx: DatabaseClient,
): Promise<void> => {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(public.ads_lead_identity_lock_key(${identity.network}, ${identity.leadgenId}))`,
  )
}

/** Whether the identity has a tombstone. Only meaningful under `lockLeadIdentity`. */
export const isLeadIdentityErased = async (
  identity: LeadIdentity,
  tx: DatabaseClient,
): Promise<boolean> => {
  const result = await tx.execute<Record<string, unknown>>(sql`
    SELECT 1 FROM "AdsLeadErasure"
    WHERE "workspaceId" = ${identity.workspaceId}::bigint
      AND "network" = ${identity.network}
      AND "leadgenId" = ${identity.leadgenId}
    LIMIT 1
  `)
  return result.rows.length > 0
}

/**
 * Keeps the link between a person and a lead outside the lead rows. Deleting an automation
 * cascades its leads away; copying their identities first (in the delete's own transaction)
 * lets a later contact deletion still tombstone those leads.
 */
export const adsLeadIdentityRepository = {
  async captureForAutomations(
    input: { workspaceId: string; automationIds: string[] },
    tx: DatabaseClient,
  ): Promise<void> {
    if (input.automationIds.length === 0) {
      return
    }
    // The rows are locked, and stay locked until the delete commits: a contact link written
    // meanwhile (to a row the delete trigger would skip for lack of a workspace) waits and then
    // finds the row gone, instead of being lost.
    await tx.execute(sql`
      WITH locked AS (
        SELECT lead."network", lead."leadgenId", lead."contactId"
        FROM "FacebookLeadAdsLead" AS lead
        WHERE lead."automationId" = ANY(ARRAY[${sql.join(
          input.automationIds.map((id) => sql`${id}`),
          sql`, `,
        )}]::bigint[])
        FOR UPDATE OF lead
      )
      INSERT INTO "AdsLeadIdentity" ("workspaceId", "network", "leadgenId", "contactId")
      SELECT DISTINCT ${input.workspaceId}::bigint, locked."network", locked."leadgenId", locked."contactId"
      FROM locked
      WHERE locked."contactId" IS NOT NULL
      ON CONFLICT DO NOTHING
    `)
  },

  /**
   * Records that a contact came from a lead, under the identity lock, and refuses an erased
   * identity with `AdsLeadErasedError`. Runs in the transaction that creates the contact
   * (so an erased lead creates nothing and publishes nothing) or in the existing-contact link.
   */
  async linkContact(
    input: LeadIdentity & { contactId: string },
    tx: DatabaseClient,
  ): Promise<void> {
    await lockLeadIdentity(input, tx)
    if (await isLeadIdentityErased(input, tx)) {
      throw new AdsLeadErasedError()
    }
    await tx.execute(sql`
      INSERT INTO "AdsLeadIdentity" ("workspaceId", "network", "leadgenId", "contactId")
      VALUES (${input.workspaceId}::bigint, ${input.network}, ${input.leadgenId}, ${input.contactId}::bigint)
      ON CONFLICT DO NOTHING
    `)
  },

  /**
   * Links a lead to a contact that already exists, in one transaction: the contact row is
   * locked first (the barrier a contact deletion takes before it reads identities) and
   * re-checked, then the identity is recorded and the lead's `contactId` is set. Returns false
   * when the contact is gone, which leaves the lead unlinked (the deletion already handled
   * its identities). Throws `AdsLeadErasedError` for an erased identity. With a
   * `processingToken` the lead row is only written while the caller still holds that
   * lease, else `AdsLeadLeaseLostError` rolls the link back.
   */
  async linkExistingContact(
    input: LeadIdentity & {
      contactId: string
      leadId: string
      processingToken?: string
    },
    tx: DatabaseClient,
  ): Promise<boolean> {
    const contact = await tx.execute<Record<string, unknown>>(sql`
      SELECT 1 FROM "Contact"
      WHERE "id" = ${input.contactId}::bigint AND "workspaceId" = ${input.workspaceId}::bigint
      FOR UPDATE
    `)
    if (contact.rows.length === 0) {
      return false
    }
    await adsLeadIdentityRepository.linkContact(input, tx)
    const linked = await tx.execute<Record<string, unknown>>(sql`
      UPDATE "FacebookLeadAdsLead" SET "contactId" = ${input.contactId}::bigint
      WHERE "id" = ${input.leadId}::bigint
        AND (${input.processingToken ?? null}::text IS NULL OR "processingToken" = ${input.processingToken ?? null})
      RETURNING "id"
    `)
    if (input.processingToken !== undefined && linked.rows.length === 0) {
      throw new AdsLeadLeaseLostError()
    }
    return true
  },
}
