import { createId } from "@chatbotx.io/utils"
import { type DatabaseClient, sql } from "../../client"
import type { AdsLeadConversationRoute } from "../../partials/ads-lead"
import { adsLeadIdentityRepository } from "./identity"

/** The network of the identity of a conversation lead (its attribution is kept in `route`). */
export const CONVERSATION_LEAD_NETWORK = "none"
/** `conversationRef` and `touchKey` of a conversation without an inbox, or a touch. */
export const CONVERSATION_NONE = "none"

type Reference = "contact" | "inbox" | "touch"

export type ConversationAttribution = {
  adId: string | null
  campaignId: string | null
  route: AdsLeadConversationRoute
}

export type ConversationLeadResult = {
  leadId: string
  occurrence: number
  created: boolean
}

/**
 * Conversation leads: a member (or an agent) turns a conversation into a lead. One open lead
 * per (workspace, contact, conversation, ad touch); once it is closed the next one for the same
 * identity is a new occurrence. The external id (`conv:` + SHA-256 of the canonical array of the
 * full identity and the occurrence) cannot collide across contacts or occurrences.
 */
export const adsLeadConversationRepository = {
  /**
   * Locks the contact (the barrier a contact deletion takes first) and checks that the inbox and
   * the ad touch belong to it and the workspace. The attribution is snapshotted from the touch, so
   * a deleted inbox or touch cannot erase it later.
   */
  async resolveReferences(
    input: {
      workspaceId: string
      contactId: string
      inboxId?: string
      touchId?: string
    },
    tx: DatabaseClient,
  ): Promise<
    | {
        ok: true
        attribution: ConversationAttribution | null
        /** The contact inbox the conversation or touch came through, when it is known. */
        contactInboxId: string | null
      }
    | { ok: false; missing: Reference }
  > {
    const contact = await tx.execute<Record<string, unknown>>(sql`
      SELECT 1 FROM "Contact"
      WHERE "id" = ${input.contactId}::bigint AND "workspaceId" = ${input.workspaceId}::bigint
      FOR UPDATE
    `)
    if (contact.rows.length === 0) {
      return { ok: false, missing: "contact" }
    }
    let contactInboxId: string | null = null
    if (input.inboxId) {
      const inbox = await tx.execute<{ contactInboxId: string }>(sql`
        SELECT link."id"::text AS "contactInboxId" FROM "ContactInbox" AS link
        JOIN "Inbox" AS inbox ON inbox."id" = link."inboxId"
        WHERE link."contactId" = ${input.contactId}::bigint AND inbox."id" = ${input.inboxId}::bigint
          AND inbox."workspaceId" = ${input.workspaceId}::bigint
        LIMIT 1
      `)
      if (inbox.rows.length === 0) {
        return { ok: false, missing: "inbox" }
      }
      contactInboxId = inbox.rows[0]?.contactInboxId ?? null
    }
    if (!input.touchId) {
      return { ok: true, attribution: null, contactInboxId }
    }
    const touch = await tx.execute<{
      contactInboxId: string
      provider: string | null
      adId: string | null
      campaignId: string | null
      adGroupId: string | null
      clickIdType: string | null
    }>(sql`
      SELECT event."contactInboxId"::text AS "contactInboxId", event."provider", event."adId", event."campaignId", event."adGroupId", event."clickIdType"
      FROM "ContactReferralEvent" AS event
      JOIN "ContactInbox" AS link ON link."id" = event."contactInboxId"
      WHERE event."id" = ${input.touchId}::bigint AND event."workspaceId" = ${input.workspaceId}::bigint
        AND event."contactId" = ${input.contactId}::bigint
        AND (${input.inboxId ?? null}::bigint IS NULL OR link."inboxId" = ${input.inboxId ?? null}::bigint)
    `)
    const row = touch.rows[0]
    if (!row) {
      return { ok: false, missing: "touch" }
    }
    return {
      ok: true,
      contactInboxId: row.contactInboxId,
      attribution: {
        adId: row.adId,
        campaignId: row.campaignId,
        route: {
          conversation: {
            provider: row.provider,
            adId: row.adId,
            campaignId: row.campaignId,
            adGroupId: row.adGroupId,
            clickIdType: row.clickIdType,
          },
        },
      },
    }
  },

  /**
   * The open lead of the identity, or a new occurrence. The allocation runs under an advisory
   * lock on the business identity; the lead's own identity is then locked and checked for a
   * tombstone before the row exists. Call it in a transaction that holds the contact lock.
   */
  async createOrFindOpen(
    input: {
      workspaceId: string
      contactId: string
      conversationRef: string
      touchKey: string
      attribution: ConversationAttribution | null
      engineProtocol: number
      actorUserId: string | null
    },
    tx: DatabaseClient,
  ): Promise<ConversationLeadResult> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ads-lead-conversation:${input.workspaceId}:${input.contactId}:${input.conversationRef}:${input.touchKey}`}, 0))`,
    )
    const open = await tx.execute<{ id: string; occurrence: number }>(sql`
      SELECT "id"::text AS "id", "occurrence" FROM "FacebookLeadAdsLead"
      WHERE "workspaceId" = ${input.workspaceId}::bigint AND "source" = 'conversation'
        AND "contactId" = ${input.contactId}::bigint AND "conversationRef" = ${input.conversationRef}
        AND "touchKey" = ${input.touchKey} AND "closedAt" IS NULL
    `)
    const existing = open.rows[0]
    if (existing) {
      return {
        leadId: existing.id,
        occurrence: existing.occurrence,
        created: false,
      }
    }
    const previous = await tx.execute<{ occurrence: number }>(sql`
      SELECT COALESCE(max("occurrence"), 0) + 1 AS "occurrence" FROM "FacebookLeadAdsLead"
      WHERE "workspaceId" = ${input.workspaceId}::bigint AND "source" = 'conversation'
        AND "contactId" = ${input.contactId}::bigint AND "conversationRef" = ${input.conversationRef}
        AND "touchKey" = ${input.touchKey}
    `)
    const occurrence = Number(previous.rows[0]?.occurrence ?? 1)
    const canonical = JSON.stringify([
      input.contactId,
      input.conversationRef,
      input.touchKey,
      occurrence,
    ])
    const leadgenIdResult = await tx.execute<{ leadgenId: string }>(
      sql`SELECT 'conv:' || encode(sha256(convert_to(${canonical}, 'UTF8')), 'hex') AS "leadgenId"`,
    )
    const leadgenId = String(leadgenIdResult.rows[0]?.leadgenId)
    // The identity lock and the tombstone check come before the row exists.
    await adsLeadIdentityRepository.linkContact(
      {
        workspaceId: input.workspaceId,
        network: CONVERSATION_LEAD_NETWORK,
        leadgenId,
        contactId: input.contactId,
      },
      tx,
    )
    const leadId = createId()
    await tx.execute(sql`
      INSERT INTO "FacebookLeadAdsLead" (
        "id", "workspaceId", "network", "leadgenId", "source", "state", "engineProtocol", "contactId",
        "conversationRef", "touchKey", "occurrence", "submittedAt", "receivedAt", "adId", "campaignId",
        "route", "steps", "createdAt", "updatedAt"
      ) VALUES (
        ${leadId}::bigint, ${input.workspaceId}::bigint, ${CONVERSATION_LEAD_NETWORK}, ${leadgenId}, 'conversation',
        'ready', ${input.engineProtocol}, ${input.contactId}::bigint, ${input.conversationRef}, ${input.touchKey},
        ${occurrence}, now(), now(), ${input.attribution?.adId ?? null}, ${input.attribution?.campaignId ?? null},
        ${input.attribution ? JSON.stringify(input.attribution.route) : null}::jsonb,
        jsonb_build_object('completedAt', now()), now(), now()
      )
    `)
    await tx.execute(sql`
      INSERT INTO "AdsLeadStatusChange" ("id", "workspaceId", "leadId", "fromStatus", "toStatus", "version", "via", "actorUserId")
      VALUES (${createId()}::bigint, ${input.workspaceId}::bigint, ${leadId}::bigint, '', 'new', 0, 'api', ${input.actorUserId}::bigint)
    `)
    const payload = {
      leadId,
      workspaceId: input.workspaceId,
      network: CONVERSATION_LEAD_NETWORK,
      leadgenId,
      source: "conversation",
      contactId: input.contactId,
      adId: input.attribution?.adId ?? null,
    }
    await tx.execute(sql`
      INSERT INTO "AdsLeadEvent" ("id", "workspaceId", "leadId", "kind", "version", "payload")
      VALUES (${createId()}::bigint, ${input.workspaceId}::bigint, ${leadId}::bigint, 'received', 1, ${JSON.stringify(payload)}::jsonb)
      ON CONFLICT ("leadId", "kind", "version") DO NOTHING
    `)
    return { leadId, occurrence, created: true }
  },
}
