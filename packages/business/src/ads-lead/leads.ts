import { db } from "@chatbotx.io/database/client"
import type { AdsLeadStatus } from "@chatbotx.io/database/partials"
import {
  type AdsLeadDetail,
  AdsLeadErasedError,
  type AdsLeadListFilters,
  type AdsLeadSummary,
  adsLeadConversationRepository,
  adsLeadRepository,
  adsLeadRolloutRepository,
  CONVERSATION_LEAD_NETWORK,
  CONVERSATION_NONE,
  type LockedLead,
  type StatusChangeResult,
} from "@chatbotx.io/database/repositories/ads-lead"
import type { z } from "zod"
import { recordLeadSignals } from "../ads-lead-signal/create"
import { logger } from "../logger"
import { assertLeadCapability, ensureLeadFeaturesFloor } from "./capability"
import { adsLeadException } from "./errors"
import { announceLeadReceived } from "./lead-events"
import { ADS_LEAD_PROTOCOL } from "./protocol"
import type {
  createLeadFromContactOutputSchema,
  leadDetailSchema,
  leadSummarySchema,
} from "./schema"

/** Who makes a change: a token or a person, and through what (`ui` the builder, `api` the public API, CLI and MCP), as the history and the idempotency scope record it. */
export type LeadActor = {
  scope: string
  userId: string | null
  via: "ui" | "api"
}

type LeadSummary = z.infer<typeof leadSummarySchema>
type LeadDetail = z.infer<typeof leadDetailSchema>

const toSummary = (row: AdsLeadSummary): LeadSummary => {
  const { erasedAt, ...rest } = row
  return { ...rest, erased: erasedAt !== null }
}

const toDetail = (row: AdsLeadDetail): LeadDetail => {
  const { answers, consent: _consent, history, ...summary } = row
  return {
    ...toSummary(summary),
    answers: Array.isArray(answers) ? (answers as LeadDetail["answers"]) : null,
    history,
  }
}

const DIGITS_ONLY = /^\d+$/

const encodeCursor = (cursor: { submittedAt: string | null; id: string }) =>
  btoa(JSON.stringify([cursor.submittedAt, cursor.id]))

const decodeCursor = (
  value: string,
): { submittedAt: string | null; id: string } => {
  try {
    const [submittedAt, id] = JSON.parse(atob(value)) as [string | null, string]
    if (
      (submittedAt === null || typeof submittedAt === "string") &&
      typeof id === "string" &&
      DIGITS_ONLY.test(id)
    ) {
      return { submittedAt, id }
    }
  } catch {
    // Falls through to the refusal below.
  }
  throw adsLeadException("stale")
}

/** SHA-256 of the input, so the same key with other input is refused. Web Crypto: no Node import in the router graph. */
const fingerprintOf = async (input: unknown): Promise<string> => {
  const bytes = new TextEncoder().encode(JSON.stringify(input))
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("")
}

/** Listing and export wait until the workspace column of old rows is filled, so they never miss a lead. */
export const assertLeadsBackfilled = async (): Promise<void> => {
  if (!(await adsLeadRepository.isBackfillDone())) {
    throw adsLeadException("backfillPending")
  }
}

export const adsLeadService = {
  async list(input: {
    workspaceId: string
    limit: number
    cursor?: string
    filters: AdsLeadListFilters
  }) {
    await assertLeadsBackfilled()
    const page = await adsLeadRepository.list({
      workspaceId: input.workspaceId,
      limit: input.limit,
      cursor: input.cursor ? decodeCursor(input.cursor) : null,
      filters: input.filters,
    })
    return {
      items: page.rows.map(toSummary),
      nextCursor: page.next ? encodeCursor(page.next) : null,
    }
  },

  async get(input: { workspaceId: string; leadId: string }) {
    const lead = await adsLeadRepository.findOne(input)
    if (!lead) {
      throw adsLeadException("notFound")
    }
    return toDetail(lead)
  },

  /**
   * Changes the status of a lead (and its history and event) in one transaction: a version
   * check, then the write. The same key with the same input returns the first result.
   */
  async setStatus(input: {
    workspaceId: string
    actor: LeadActor
    leadId: string
    status: AdsLeadStatus
    expectedVersion?: number
    idempotencyKey?: string
  }): Promise<StatusChangeResult> {
    return await changeLead({
      ...input,
      procedure: "setStatus",
      fingerprintInput: {
        leadId: input.leadId,
        status: input.status,
        expectedVersion: input.expectedVersion ?? null,
      },
      nextState: (lead) => ({ status: input.status, value: undefined, lead }),
    })
  },

  /** Sets or clears the value of a lead (an exact decimal and its currency). */
  async setValue(input: {
    workspaceId: string
    actor: LeadActor
    leadId: string
    value: string | null
    currency: string | null
    expectedVersion?: number
    idempotencyKey?: string
  }): Promise<StatusChangeResult> {
    // A value without a currency, or a currency without a value, is no value.
    const isCleared = input.value === null || input.currency === null
    return await changeLead({
      ...input,
      procedure: "setValue",
      fingerprintInput: {
        leadId: input.leadId,
        value: input.value,
        currency: input.currency,
        expectedVersion: input.expectedVersion ?? null,
      },
      nextState: (lead) => ({
        status: lead.status,
        value: isCleared
          ? { amount: null, currency: null }
          : { amount: input.value, currency: input.currency },
        lead,
      }),
    })
  },

  /**
   * Turns a conversation into a lead. Needs the lead engine to be on (the same admission as a
   * receipt), raises the capability floors first, and returns the open lead of the same
   * conversation and touch when there is one.
   */
  async createFromContact(input: {
    workspaceId: string
    actor: LeadActor
    contactId: string
    inboxId?: string
    touchId?: string
    idempotencyKey?: string
  }): Promise<z.infer<typeof createLeadFromContactOutputSchema>> {
    await ensureLeadFeaturesFloor()
    const fingerprint = await fingerprintOf({
      contactId: input.contactId,
      inboxId: input.inboxId ?? null,
      touchId: input.touchId ?? null,
    })
    // Set only by the call that wrote the lead, never by a replay or a find of the open one.
    let newLeadAd: { adId: string | null; adNetwork: string | null } | undefined
    let contactInboxIdOfNewLead: string | undefined
    const result = await db.transaction(async (tx) => {
      const request = input.idempotencyKey
        ? await adsLeadRepository.beginRequest(
            {
              workspaceId: input.workspaceId,
              actorScope: input.actor.scope,
              procedure: "createFromContact",
              idempotencyKey: input.idempotencyKey,
              fingerprint,
            },
            tx,
          )
        : null
      if (request?.kind === "replay") {
        return request.result as z.infer<
          typeof createLeadFromContactOutputSchema
        >
      }
      if (request?.kind === "reused") {
        throw adsLeadException("idempotencyKeyReused")
      }
      const rollout = await adsLeadRolloutRepository.readForShare(tx)
      if (rollout?.mode !== "receipts") {
        throw adsLeadException("receiptsNotEnabled")
      }
      await assertLeadCapability(tx, "processing")
      const references = await adsLeadConversationRepository.resolveReferences(
        input,
        tx,
      )
      if (!references.ok) {
        throw adsLeadException(
          references.missing === "contact"
            ? "contactNotFound"
            : "touchNotFound",
        )
      }
      let created: Awaited<
        ReturnType<typeof adsLeadConversationRepository.createOrFindOpen>
      >
      try {
        created = await adsLeadConversationRepository.createOrFindOpen(
          {
            workspaceId: input.workspaceId,
            contactId: input.contactId,
            conversationRef: input.inboxId ?? CONVERSATION_NONE,
            touchKey: input.touchId ?? CONVERSATION_NONE,
            attribution: references.attribution,
            engineProtocol: ADS_LEAD_PROTOCOL,
            actorUserId: input.actor.userId,
          },
          tx,
        )
      } catch (error) {
        if (error instanceof AdsLeadErasedError) {
          throw adsLeadException("erased")
        }
        throw error
      }
      if (created.created) {
        contactInboxIdOfNewLead = references.contactInboxId ?? undefined
        newLeadAd = {
          adId: references.attribution?.adId ?? null,
          adNetwork:
            references.attribution?.route.conversation.provider ?? null,
        }
      }
      if (request?.kind === "new") {
        await adsLeadRepository.finishRequest(
          {
            requestId: request.requestId,
            leadId: created.leadId,
            result: created,
          },
          tx,
        )
      }
      return created
    })
    if (newLeadAd) {
      // The lead is stored and the caller asked for it: a queue that is down is logged, not an error of the call.
      try {
        await announceLeadReceived({
          workspaceId: input.workspaceId,
          leadId: result.leadId,
          contactId: input.contactId,
          contactInboxId: contactInboxIdOfNewLead,
          network: CONVERSATION_LEAD_NETWORK,
          source: "conversation",
          ...newLeadAd,
          formId: null,
        })
      } catch (err) {
        logger.warn(
          { err, leadId: result.leadId },
          "lead received trigger event was not queued",
        )
      }
    }
    return result
  },

  /** Closes an open conversation lead; the next one for the same conversation and touch is a new occurrence. */
  async close(input: { workspaceId: string; leadId: string }) {
    return await db.transaction(async (tx) => {
      const lead = await adsLeadRepository.lockOne(input, tx)
      if (!lead) {
        throw adsLeadException("notFound")
      }
      if (lead.source !== "conversation") {
        throw adsLeadException("notConversation")
      }
      if (lead.erasedAt) {
        throw adsLeadException("erased")
      }
      if (!lead.closedAt) {
        await adsLeadRepository.close({ leadId: lead.id }, tx)
      }
      return { leadId: lead.id, closed: true as const }
    })
  },

  /** Erases one lead: tombstone, answers gone, exports that may hold it invalidated. Idempotent. */
  async erase(input: { workspaceId: string; leadId: string }) {
    await db.transaction(async (tx) => {
      await assertLeadCapability(tx, "maintenance")
      if (!(await adsLeadRepository.erase(input, tx))) {
        throw adsLeadException("notFound")
      }
    })
    return { leadId: input.leadId, erased: true as const }
  },

  /** Erases the leads of a contact that stays, through the function the contact deletion runs. */
  async eraseContact(input: { workspaceId: string; contactId: string }) {
    const identities = await db.transaction(async (tx) => {
      await assertLeadCapability(tx, "maintenance")
      return await adsLeadRepository.eraseForContact(input, tx)
    })
    if (identities === null) {
      throw adsLeadException("contactNotFound")
    }
    return { contactId: input.contactId, erasedLeadIdentities: identities }
  },
}

/** The shared shape of a status or value change: idempotency, the row lock, the version check, the write. */
const changeLead = async (input: {
  workspaceId: string
  actor: LeadActor
  leadId: string
  procedure: string
  expectedVersion?: number
  idempotencyKey?: string
  fingerprintInput: unknown
  nextState: (lead: LockedLead) => {
    status: AdsLeadStatus
    value: { amount: string | null; currency: string | null } | undefined
    lead: LockedLead
  }
}): Promise<StatusChangeResult> => {
  const fingerprint = await fingerprintOf(input.fingerprintInput)
  return await db.transaction(async (tx) => {
    const request = input.idempotencyKey
      ? await adsLeadRepository.beginRequest(
          {
            workspaceId: input.workspaceId,
            actorScope: input.actor.scope,
            procedure: input.procedure,
            idempotencyKey: input.idempotencyKey,
            fingerprint,
          },
          tx,
        )
      : null
    if (request?.kind === "replay") {
      return request.result as StatusChangeResult
    }
    if (request?.kind === "reused") {
      throw adsLeadException("idempotencyKeyReused")
    }
    await assertLeadCapability(tx, "processing")
    const lead = await lockMutable(input, tx)
    if (
      input.expectedVersion !== undefined &&
      input.expectedVersion !== lead.version
    ) {
      throw adsLeadException("stale")
    }
    const next = input.nextState(lead)
    const unchanged =
      next.status === lead.status &&
      (next.value === undefined ||
        (next.value.amount === lead.value &&
          next.value.currency === lead.currency))
    const result: StatusChangeResult = unchanged
      ? {
          leadId: lead.id,
          status: lead.status,
          value: lead.value,
          currency: lead.currency,
          version: lead.version,
        }
      : await adsLeadRepository.applyChange(
          {
            lead,
            workspaceId: input.workspaceId,
            status: next.status,
            value: next.value,
            via: input.actor.via,
            actorUserId: input.actor.userId,
          },
          tx,
        )
    if (next.status !== lead.status) {
      // A value-only change never tells a network anything.
      await recordLeadSignals(
        {
          lead,
          workspaceId: input.workspaceId,
          toStatus: next.status,
          version: result.version,
          value: result.value,
          currency: result.currency,
          now: new Date(),
        },
        tx,
      )
    }
    if (request?.kind === "new") {
      await adsLeadRepository.finishRequest(
        { requestId: request.requestId, leadId: lead.id, result },
        tx,
      )
    }
    return result
  })
}

/** The locked lead, if it exists in the workspace and may be changed. */
const lockMutable = async (
  input: { workspaceId: string; leadId: string },
  tx: Parameters<typeof adsLeadRepository.lockOne>[1],
) => {
  const lead = await adsLeadRepository.lockOne(input, tx)
  if (!lead) {
    throw adsLeadException("notFound")
  }
  if (lead.erasedAt) {
    throw adsLeadException("erased")
  }
  if (lead.state === "legacy" || lead.state === "quarantined") {
    throw adsLeadException("notMutable")
  }
  return lead
}
