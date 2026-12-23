import { type DatabaseClient, db, sql } from "@chatbotx.io/database/client"
import type { AdsOutcomeType } from "@chatbotx.io/database/partials"
import {
  contactInboxRepository,
  contactReferralEventRepository,
  contactRepository,
  createMessageRepository,
  type EligibleDirectMessage,
  type ExactTimeBound,
  type IMessageRepository,
  listDirectConversationIdsByContact,
  workspaceRepository,
} from "@chatbotx.io/database/repositories"
import { advertisingAttributionFactRepository } from "@chatbotx.io/database/repositories/advertising-attribution-fact"
import type {
  AdvertisingAttributionFactModel,
  ContactInboxModel,
} from "@chatbotx.io/database/types"
import type {
  AdsAttributionMessageJobData,
  AdsAttributionRecountCursor,
  AdsAttributionRecountJobData,
} from "@chatbotx.io/worker-config"
import { CONVERSATION_QUIET_MS, factRetentionCutoff } from "./constants"
import { recordCountedSince } from "./counted-since"
import { buildFactPayload, retractedPayload } from "./fact-payload"
import { isAdsAttributionEnabled } from "./keys"

/** Messages one recount job handles; the rest goes to a continuation job. */
export const RECOUNT_PAGE_SIZE = 100

/** Messages one read of a time window returns; a longer window is read in several. */
const WINDOW_READ_SIZE = 1000

/** The most messages one live job looks at to find the one it was queued for. */
const LOCATE_MESSAGE_LIMIT = 1000

/** Recounts and the live lookup read messages up to a millisecond edge. */
const EDGE_MICROS = 1000

const QUIET_MICROS = CONVERSATION_QUIET_MS * 1000

const phoneKey = (messageId: string): string => `phone:${messageId}`

/** Microseconds since the epoch of a fixed-width UTC timestamp text. */
const microsOf = (text: string): number => {
  const [whole = "", fraction = ""] = text.replace("Z", "").split(".")
  return (
    Date.parse(`${whole}Z`) * 1000 + Number(fraction.padEnd(6, "0").slice(0, 6))
  )
}

type Scope = {
  tx: DatabaseClient
  workspaceId: string
  contactInbox: ContactInboxModel
  conversationIds: string[]
  messages: IMessageRepository
}

type StoredFacts = Map<string, AdvertisingAttributionFactModel>

const listMessages = (
  scope: Scope,
  params: {
    createdAfter: ExactTimeBound
    createdThrough: ExactTimeBound
    incomingOnly: boolean
    limit: number
    after?: AdsAttributionRecountCursor
  },
): Promise<EligibleDirectMessage[]> =>
  scope.messages.listEligibleDirectMessages({
    workspaceId: scope.workspaceId,
    contactInboxId: scope.contactInbox.id,
    conversationIds: scope.conversationIds,
    ...params,
  })

/** The stored message with its exact time; null when it is deleted or not a direct message. */
const locateMessage = async (
  scope: Scope,
  messageId: string,
  createdAt: string,
): Promise<EligibleDirectMessage | null> => {
  const found = await listMessages(scope, {
    createdAfter: { at: createdAt, plusMicros: -EDGE_MICROS },
    createdThrough: { at: createdAt, plusMicros: EDGE_MICROS },
    incomingOnly: true,
    limit: LOCATE_MESSAGE_LIMIT,
  })
  return found.find((message) => message.id === messageId) ?? null
}

/** Whether an eligible message, in either direction, precedes `message` within the quiet period. */
const hasPredecessorInQuiet = async (
  scope: Scope,
  message: EligibleDirectMessage,
): Promise<boolean> => {
  const [oldest] = await listMessages(scope, {
    createdAfter: { at: message.createdAtText, plusMicros: -QUIET_MICROS },
    createdThrough: { at: message.createdAtText },
    incomingOnly: false,
    limit: 1,
  })
  return oldest !== undefined && oldest.id !== message.id
}

/** The next eligible incoming message within the quiet period after `message`. */
const findSuccessor = async (
  scope: Scope,
  message: EligibleDirectMessage,
): Promise<EligibleDirectMessage | null> => {
  const [next] = await listMessages(scope, {
    createdAfter: { at: message.createdAtText, plusMicros: -1 },
    createdThrough: { at: message.createdAtText, plusMicros: QUIET_MICROS },
    after: { createdAt: message.createdAtText, id: message.id },
    incomingOnly: true,
    limit: 1,
  })
  return next ?? null
}

const readFacts = async (
  scope: Scope,
  outcomeType: AdsOutcomeType,
  outcomeKeys: string[],
): Promise<StoredFacts> => {
  const facts = await advertisingAttributionFactRepository.findMany(
    { workspaceId: scope.workspaceId, outcomeType, outcomeKeys },
    scope.tx,
  )
  return new Map(facts.map((fact) => [fact.outcomeKey, fact]))
}

const writeFact = async (
  scope: Scope,
  outcomeType: AdsOutcomeType,
  message: EligibleDirectMessage,
  outcomeKey: string,
  stored: AdvertisingAttributionFactModel | undefined,
): Promise<void> => {
  // An outcome past retention is never recorded, so a recount cannot bring back
  // a fact the daily cleanup deleted.
  if (message.createdAt < factRetentionCutoff()) {
    return
  }
  const touch = await contactReferralEventRepository.findWinningAdTouch(
    {
      workspaceId: scope.workspaceId,
      contactInboxId: scope.contactInbox.id,
      at: message.createdAtText,
    },
    scope.tx,
  )
  await advertisingAttributionFactRepository.upsert(
    buildFactPayload({
      identity: {
        workspaceId: scope.workspaceId,
        outcomeType,
        outcomeKey,
        outcomeOccurredAt: message.createdAt,
      },
      contactInbox: scope.contactInbox,
      touch,
    }),
    stored ?? null,
    scope.tx,
  )
}

const retractFact = async (
  scope: Scope,
  stored: AdvertisingAttributionFactModel | undefined,
): Promise<void> => {
  // Past retention the fact is deleted by the cleanup; a recount must not bring it back.
  if (stored && stored.outcomeOccurredAt >= factRetentionCutoff()) {
    await advertisingAttributionFactRepository.upsert(
      retractedPayload(stored),
      stored,
      scope.tx,
    )
  }
}

/**
 * Whether each message has an eligible predecessor within the quiet period,
 * by message id. The first message's predecessor is one bounded lookup; the
 * rest are decided in memory while the eligible messages up to the last one
 * are streamed in pages, so no more than one page is held.
 */
const findPredecessorFlags = async (
  scope: Scope,
  messages: EligibleDirectMessage[],
  first: EligibleDirectMessage,
  last: EligibleDirectMessage,
): Promise<Map<string, boolean>> => {
  const wanted = new Set(messages.map((message) => message.id))
  const flags = new Map([[first.id, await hasPredecessorInQuiet(scope, first)]])
  if (first.id === last.id) {
    return flags
  }
  let previous = first
  let after: AdsAttributionRecountCursor | undefined = {
    createdAt: first.createdAtText,
    id: first.id,
  }
  while (after) {
    const page: EligibleDirectMessage[] = await listMessages(scope, {
      createdAfter: { at: first.createdAtText, plusMicros: -1 },
      createdThrough: { at: last.createdAtText },
      incomingOnly: false,
      limit: WINDOW_READ_SIZE,
      after,
    })
    for (const message of page) {
      if (wanted.has(message.id)) {
        flags.set(
          message.id,
          microsOf(message.createdAtText) - microsOf(previous.createdAtText) <
            QUIET_MICROS,
        )
      }
      previous = message
    }
    const end = page.at(-1)
    after =
      end && page.length === WINDOW_READ_SIZE
        ? { createdAt: end.createdAtText, id: end.id }
        : undefined
  }
  return flags
}

/**
 * Writes the conversation fact of each message that started one and retracts
 * the fact of each that did not. `messages` are incoming, oldest first, and
 * span at most the quiet period. The stored facts are read together.
 */
const settleConversationFacts = async (
  scope: Scope,
  messages: EligibleDirectMessage[],
): Promise<void> => {
  const first = messages[0]
  const last = messages.at(-1)
  if (!(first && last)) {
    return
  }
  const flags = await findPredecessorFlags(scope, messages, first, last)
  const stored = await readFacts(
    scope,
    "conversationStarted",
    messages.map((message) => message.id),
  )
  for (const message of messages) {
    if (flags.get(message.id)) {
      await retractFact(scope, stored.get(message.id))
    } else {
      await writeFact(
        scope,
        "conversationStarted",
        message,
        message.id,
        stored.get(message.id),
      )
    }
  }
}

/**
 * Re-credits the phone fact of each message that has one, when its touch
 * changed. Never creates one: phones count from the day the facts were
 * switched on.
 */
const recreditPhoneFacts = async (
  scope: Scope,
  messages: EligibleDirectMessage[],
): Promise<void> => {
  const stored = await readFacts(
    scope,
    "phoneCaptured",
    messages.map((message) => phoneKey(message.id)),
  )
  for (const message of messages) {
    const fact = stored.get(phoneKey(message.id))
    if (fact) {
      await writeFact(scope, "phoneCaptured", message, fact.outcomeKey, fact)
    }
  }
}

/**
 * Runs `run` in one main-database transaction holding the workspace fence, the
 * live contact and a per-contact-inbox lock, so two jobs of one contact inbox
 * never decide at the same time. Does nothing when the workspace is being
 * purged or the contact is gone.
 */
const withContactInboxLock = async (
  input: { workspaceId: string; contactInboxId: string },
  run: (scope: Scope) => Promise<void>,
): Promise<void> => {
  const messages = await createMessageRepository()
  await db.transaction(async (tx) => {
    const { workspaceId, contactInboxId } = input
    if (
      !(await workspaceRepository.lockWorkspaceForChildWrite(
        { workspaceId },
        tx,
      ))
    ) {
      return
    }
    const contactInbox = await contactInboxRepository.findModelByIdForWorkspace(
      { id: contactInboxId, workspaceId },
      tx,
    )
    if (!contactInbox) {
      return
    }
    const live = await contactRepository.lockLiveIds(
      { workspaceId, ids: [contactInbox.contactId] },
      tx,
    )
    if (!live.has(contactInbox.contactId)) {
      return
    }
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`ads-attribution:${workspaceId}:${contactInboxId}`}, 0))`,
    )
    const conversationIds = await listDirectConversationIdsByContact(
      { workspaceId, contactId: contactInbox.contactId },
      tx,
    )
    await run({ tx, workspaceId, contactInbox, conversationIds, messages })
  })
}

class AdsAttributionService {
  /**
   * Derives the facts of one inbound message: whether it started a conversation
   * (and whether the next message, already stored, no longer does), and the
   * phone number it carried. A read failure (a message database down) throws, so
   * the job retries and never decides on a partial view.
   */
  async processMessage(
    job: AdsAttributionMessageJobData["data"],
  ): Promise<void> {
    if (!isAdsAttributionEnabled()) {
      return
    }
    await recordCountedSince()
    await withContactInboxLock(job, async (scope) => {
      const message = await locateMessage(
        scope,
        job.messageId,
        job.messageCreatedAt,
      )
      if (!message) {
        const stored = await readFacts(scope, "conversationStarted", [
          job.messageId,
        ])
        await retractFact(scope, stored.get(job.messageId))
        return
      }
      if (job.conversationCandidate) {
        // An earlier message that was stored late can end the next one's start.
        const successor = await findSuccessor(scope, message)
        await settleConversationFacts(
          scope,
          successor ? [message, successor] : [message],
        )
      }
      if (job.phone) {
        const stored = await readFacts(scope, "phoneCaptured", [
          phoneKey(message.id),
        ])
        await writeFact(
          scope,
          "phoneCaptured",
          message,
          phoneKey(message.id),
          stored.get(phoneKey(message.id)),
        )
      }
    })
  }

  /**
   * Re-derives the facts of the contact inbox's inbound messages in a range, a
   * page at a time. Resolves the cursor of the next page, or null when done.
   */
  async recount(
    job: AdsAttributionRecountJobData["data"],
  ): Promise<AdsAttributionRecountCursor | null> {
    if (!isAdsAttributionEnabled()) {
      return null
    }
    await recordCountedSince()
    let next: AdsAttributionRecountCursor | null = null
    await withContactInboxLock(job, async (scope) => {
      const page = await listMessages(scope, {
        createdAfter: { at: job.from, plusMicros: -EDGE_MICROS },
        createdThrough: { at: job.to },
        after: job.cursor,
        incomingOnly: true,
        limit: RECOUNT_PAGE_SIZE,
      })
      // A page spans at most the quiet period; the first message past it starts the next page.
      const [head] = page
      const cut = head
        ? page.findIndex(
            (message) =>
              microsOf(message.createdAtText) - microsOf(head.createdAtText) >
              QUIET_MICROS,
          )
        : -1
      const kept = cut === -1 ? page : page.slice(0, cut)
      await settleConversationFacts(scope, kept)
      await recreditPhoneFacts(scope, kept)
      const last = kept.at(-1)
      next =
        last && (cut !== -1 || page.length === RECOUNT_PAGE_SIZE)
          ? { createdAt: last.createdAtText, id: last.id }
          : null
    })
    return next
  }
}

export const adsAttributionService = new AdsAttributionService()
