// biome-ignore-all lint/suspicious/noBitwiseOperators: bit-packing 63-bit snowflake IDs

import { describeDatabaseError } from "@chatbotx.io/database/client"
import type {
  BulkCreateAttachmentInput,
  CreateMessageInput,
  IMessageRepository,
  StoredMessageSourceRow,
} from "@chatbotx.io/database/repositories"
import {
  contactRepository,
  createMessageRepository,
} from "@chatbotx.io/database/repositories"
import { type IncomingMessage, toKeepOriginal } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import { CONVERSATION_QUIET_MS } from "../ads-attribution/constants"
import { enqueueAdsAttributionRecount } from "../ads-attribution/recount-enqueue"
import { contactService } from "../contact/service"
import { contactInboxService } from "../contact-inbox/service"
import { conversationService } from "../conversation/service"
import { logger } from "../logger"

/**
 * Writes channel message history pulled from a provider API (coexist history
 * sync, AhaChat import, the inbox "sync messages" button) for one known
 * Contact/ContactInbox/Conversation. Moved from the worker's
 * `coexist/bulk-historical-import.ts` so the builder can run a per-contact
 * resync inline; the worker re-exports everything under the original names.
 */

// ---------- Coexist time-derived Message IDs ----------
// Layout mirrors `@chatbotx.io/utils` `createId()` shift so coexist IDs share
// the same numeric magnitude/length as live snowflakes:
//   high → low: [ 53 bits ms since epoch ][ 14 bits disambiguator ]
//   ts_shift = 14   (identical to uuniq layout)
// The high 53 bits are a pure function of `createdAt`, so `ORDER BY id` ≡
// `ORDER BY createdAt` for historically-imported rows.
//
// The low 14 bits disambiguate messages that share the same createdAt-second.
// They are derived from a stable hash of `(contactInboxId, sourceId)` — NOT the
// run — so the id is a pure function of (createdAt, contactInboxId, sourceId).
// Including `contactInboxId` is essential: the DB PK is (id, createdAt) but the
// upsert arbiter is (contactInboxId, sourceId, createdAt). If the id ignored
// contactInboxId, importing the SAME message into a DIFFERENT ContactInbox
// (e.g. after a disconnect/reconnect mints a new ContactInbox) would re-mint
// the old id, which the arbiter can't catch (different contactInboxId) → PK
// collision. Keying the disambiguator on contactInboxId too keeps ids
// idempotent per (contactInboxId, sourceId, createdAt) AND unique across
// ContactInboxes. Two distinct messages only clash on a rare 14-bit hash
// collision, resolved by the per-import probe below and `convergePkCollisions`
// (which re-mints the colliding rows when `bulkCreate` raises a PK violation).

const COEXIST_EPOCH_MS = new Date("2004-02-01").getTime()
const COEXIST_TS_BITS = 53n
const COEXIST_DISAMBIG_BITS = 14n
const COEXIST_TS_SHIFT = COEXIST_DISAMBIG_BITS
const COEXIST_DISAMBIG_MASK = (1n << COEXIST_DISAMBIG_BITS) - 1n
const COEXIST_MAX_TS = 1n << COEXIST_TS_BITS
const COEXIST_DISAMBIG_SPACE = 1n << COEXIST_DISAMBIG_BITS

export type HistoricalIdFactory = (
  date: Date,
  sourceId: string,
  contactInboxId: string,
) => string

// FNV-1a over the disambiguator key, folded into the 14-bit space. Pure and
// deterministic: the same key always maps to the same starting slot.
const hashKey = (key: string): bigint => {
  let hash = 2_166_136_261
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 16_777_619)
  }
  return BigInt(hash >>> 0) & COEXIST_DISAMBIG_MASK
}

export const createHistoricalIdFactory = (): HistoricalIdFactory => {
  // Ids minted in THIS import. Lets distinct messages that hash to the same
  // disambiguator at the same second probe forward to a free slot instead of
  // emitting a duplicate (id, createdAt) within one batch. Also lets a retry
  // (re-calling for the same message) advance past the colliding slot.
  const used = new Set<bigint>()

  return (date: Date, sourceId: string, contactInboxId: string): string => {
    const baseTs = BigInt(date.getTime() - COEXIST_EPOCH_MS)
    if (baseTs < 0n || baseTs >= COEXIST_MAX_TS) {
      throw new Error(
        `createHistoricalIdFactory: ${date.toISOString()} out of range`,
      )
    }
    // Key on (contactInboxId, sourceId) so the same message in a different
    // ContactInbox mints a different id — see the layout note above.
    const start = hashKey(`${contactInboxId}:${sourceId}`)
    let ts = baseTs
    while (ts < COEXIST_MAX_TS) {
      for (let offset = 0n; offset < COEXIST_DISAMBIG_SPACE; offset++) {
        const disambiguator = (start + offset) & COEXIST_DISAMBIG_MASK
        const id = (ts << COEXIST_TS_SHIFT) | disambiguator
        if (!used.has(id)) {
          used.add(id)
          return id.toString()
        }
      }
      ts += 1n
    }
    throw new Error(
      `createHistoricalIdFactory: exhausted disambiguator space at ${date.toISOString()}`,
    )
  }
}

export const decodeHistoricalId = (
  id: string,
): { timestampMs: number; disambiguator: number } => {
  const v = BigInt(id)
  return {
    timestampMs: Number(v >> COEXIST_TS_SHIFT) + COEXIST_EPOCH_MS,
    disambiguator: Number(v & COEXIST_DISAMBIG_MASK),
  }
}

/** Keep the numerically larger of two message-id strings (null-safe). The
 *  single "newest id wins" rule shared by `maxMessageId`, the per-conversation
 *  merge below, and messenger-sync's per-page fold. */
export const maxNumericId = (
  a: string | null,
  b: string | null,
): string | null => {
  if (a === null) {
    return b
  }
  if (b === null) {
    return a
  }
  return BigInt(a) < BigInt(b) ? b : a
}

/** Ids are time-ordered snowflakes (ORDER BY id ≡ ORDER BY createdAt), so the
 *  max id over the rows bulkCreate actually inserted IS the newest
 *  sync-inserted message — direction-agnostic (incoming and outgoing both
 *  count). Duplicates skipped by onConflictDoNothing are absent from
 *  insertedRows and never drive the marker. */
const maxMessageId = (rows: ReadonlyArray<{ id: string }>): string | null =>
  rows.reduce<string | null>((max, row) => maxNumericId(max, row.id), null)

const isUniqueMessagePkViolation = (err: unknown): boolean => {
  // Drizzle wraps the pg error, so code/constraint live on `.cause` (sometimes
  // nested). Walk the cause chain. pg exposes the constraint as `constraint`
  // (older shims used `constraint_name`). TimescaleDB reports the chunk-prefixed
  // name like "17_17_Message_pkey", so match by suffix rather than equality.
  let current: unknown = err
  for (let depth = 0; depth < 5 && current; depth++) {
    if (typeof current !== "object") {
      return false
    }
    const e = current as {
      code?: string
      constraint?: string
      constraint_name?: string
      cause?: unknown
    }
    const constraint = e.constraint ?? e.constraint_name
    if (e.code === "23505" && constraint?.endsWith("Message_pkey")) {
      return true
    }
    current = e.cause
  }
  return false
}

/**
 * Cap on how many times a single row's id is re-minted while probing past
 * DB-occupied `(id, createdAt)` slots. Each attempt advances the factory's
 * disambiguator; 64 is far beyond any realistic same-second slot occupancy, so
 * exhausting it signals something genuinely wrong and is surfaced loudly.
 */
const MAX_PK_REMINT_ATTEMPTS = 64

/**
 * Insert a single row that PK-collided, re-minting its id until it lands in a
 * free `(id, createdAt)` slot. Each `makeMessageId` call advances the factory's
 * in-process `used` set, so successive attempts probe forward instead of
 * re-emitting the colliding id. Genuine duplicates never reach here — they
 * match the arbiter and are swallowed silently by `bulkCreate`.
 */
const remintRow = async (
  repository: IMessageRepository,
  row: CreateMessageInput,
  makeMessageId: HistoricalIdFactory,
  contactInboxId: string,
  runId: string,
): Promise<{ id: string; sourceId: string | null }[]> => {
  for (let attempt = 0; attempt < MAX_PK_REMINT_ATTEMPTS; attempt++) {
    const reminted: CreateMessageInput = {
      ...row,
      id: makeMessageId(
        row.createdAt as Date,
        row.sourceId ?? "",
        contactInboxId,
      ),
    }
    try {
      return await repository.bulkCreate([reminted])
    } catch (err) {
      if (!isUniqueMessagePkViolation(err)) {
        throw err
      }
      // Still colliding — loop; the next mint advances to another slot.
    }
  }
  logger.error(
    {
      runId,
      sourceId: row.sourceId,
      createdAt: row.createdAt,
      attempts: MAX_PK_REMINT_ATTEMPTS,
    },
    "[coexist] Message PK collision unresolved after re-minting — giving up on row",
  )
  throw new Error(
    `[coexist] Message PK collision unresolved after ${MAX_PK_REMINT_ATTEMPTS} re-mints (sourceId=${row.sourceId})`,
  )
}

/**
 * Converge a batch that is KNOWN to contain at least one PK `(id, createdAt)`
 * collision the repository's arbiter `(contactInboxId, sourceId, createdAt)`
 * does not catch.
 *
 * A PK-thrown row is ALWAYS a distinct message: a genuine re-import matches the
 * arbiter and is swallowed by `onConflictDoNothing`, never throwing. The clash
 * is a rare 14-bit id-hash collision with a row already in the DB — invisible
 * to `makeMessageId`'s in-process `used` set. We isolate the colliders by
 * splitting the batch in halves (a half whose rows are all fine still inserts
 * in one bulk call), and re-mint only the single rows that truly collide. This
 * shifts only the offending rows and provably converges, unlike the previous
 * whole-batch re-mint which just traded one collision for another.
 *
 * Re-minting is safe for idempotency: the stored id no longer equals the
 * deterministic id, but a future re-import is deduped by the arbiter tuple, not
 * the id.
 */
const convergePkCollisions = async (
  repository: IMessageRepository,
  inputs: CreateMessageInput[],
  makeMessageId: HistoricalIdFactory,
  contactInboxId: string,
  runId: string,
): Promise<{ id: string; sourceId: string | null }[]> => {
  if (inputs.length === 1) {
    return await remintRow(
      repository,
      inputs[0],
      makeMessageId,
      contactInboxId,
      runId,
    )
  }

  const mid = Math.floor(inputs.length / 2)
  const halves = [inputs.slice(0, mid), inputs.slice(mid)]
  const out: { id: string; sourceId: string | null }[] = []
  // Sequential, not parallel: all rows share one factory `used` set, so
  // concurrent minting would race on slot assignment.
  for (const half of halves) {
    try {
      out.push(...(await repository.bulkCreate(half)))
    } catch (err) {
      if (!isUniqueMessagePkViolation(err)) {
        throw err
      }
      out.push(
        ...(await convergePkCollisions(
          repository,
          half,
          makeMessageId,
          contactInboxId,
          runId,
        )),
      )
    }
  }
  return out
}

export type HistoricalMessage = IncomingMessage & { createdAt?: Date }

export type BulkImportMessagesResult = {
  importedMessages: number
  skippedMessages: number
  /** Attachment row IDs inserted alongside imported messages. Empty when no
   *  message in this call carried an `attachments[]` payload. Callers enqueue
   *  one `coexistAttachmentDownload` job per ID to mirror bytes to S3. */
  insertedAttachmentIds: string[]
  /** Newest API-provided message createdAt in this call (null when none).
   *  Returned so a batching caller can defer the per-row ContactInbox/
   *  Conversation activity bumps and apply them in a single statement per table
   *  for the whole bulk. */
  newestMessageAt: Date | null
  /** Oldest API-provided message createdAt in this call (null when none).
   *  Used only for ContactInbox.firstInteractionAt. */
  oldestMessageAt: Date | null
  /** Newest API-provided incoming message createdAt in this call (null when
   *  none). Used only for ContactInbox.lastIncomingMessageAt. */
  newestIncomingMessageAt: Date | null
  /** Id of the newest message actually inserted by this call, either
   *  direction; null when nothing was inserted. Computed from ALL
   *  `insertedRows`, independent of `newestMessageAt` — a message inserted
   *  with `fallbackCreatedAt` (invalid/missing API timestamp) still counts
   *  here even though it never counts toward `newestMessageAt`. */
  newestMessageId: string | null
  /** Earliest persisted `createdAt` of a contact-authored message of this pull
   *  (null when none): the rows this call wrote plus the copies it found
   *  already stored, so a retry after a crash reports them again. Exact UTC
   *  microsecond text (`toUtcMicrosText`): a stored copy's `Date` would cut it
   *  to milliseconds and the marker could end up below the real message. */
  firstCustomerMessageAt: string | null
}

/** One contact's activity-timestamp bump, collected by a batching caller.
 *  A whole batch belongs to one workspace — the caller passes `workspaceId`
 *  to `applyCoexistActivityUpdates` instead of repeating it per row. */
export type CoexistActivityUpdate = {
  contactInboxId: string
  contactId: string
  conversationId: string
  /** Null when no message in this update carried a valid API timestamp
   *  (e.g. all inserted with `fallbackCreatedAt`) — the row can still exist
   *  purely to carry `aiMarkerMessageId` for the AI-context marker. */
  newestMessageAt: Date | null
  oldestMessageAt: Date | null
  newestIncomingMessageAt: Date | null
  /** Id of the newest sync-inserted message for this conversation (either
   *  direction). Set by default so the AI ignores synced history; callers
   *  null it out only when the integration opted into letting the AI read
   *  synced history. Null = do not advance the marker. */
  aiMarkerMessageId: string | null
  /** Earliest persisted contact-authored message as exact UTC microsecond text; null = leave the marker untouched. */
  firstCustomerMessageAt: string | null
}

type ContactInboxMerge = {
  newestMessageAt: Date
  oldestMessageAt: Date
  newestIncomingMessageAt: Date | null
  contactId: string
}

type ConversationMerge = {
  newestMessageAt: Date | null
  aiMarkerMessageId: string | null
  firstCustomerMessageAt: string | null
}

/**
 * A time as fixed-width UTC text with all six microsecond digits
 * (`YYYY-MM-DDTHH:MM:SS.UUUUUUZ`), the form the message databases return: it
 * sorts as text and round-trips through `::timestamptz` without losing the
 * microseconds a `Date` cannot hold.
 */
const toUtcMicrosText = (date: Date): string =>
  date.toISOString().replace("Z", "000Z")

/** The earlier of two `toUtcMicrosText` times (null-safe); fixed width, so a text compare is exact. */
export const earlierOf = (
  a: string | null,
  b: string | null,
): string | null => {
  if (!(a && b)) {
    return a ?? b
  }
  return a < b ? a : b
}

/** Fold one update into the per-ContactInbox tracking map. Rows without valid
 *  API timestamps carry nothing for ContactInbox and are skipped. */
const mergeContactInboxUpdate = (
  map: Map<string, ContactInboxMerge>,
  u: CoexistActivityUpdate,
): void => {
  if (u.newestMessageAt === null || u.oldestMessageAt === null) {
    return
  }
  const existing = map.get(u.contactInboxId)
  if (!existing) {
    map.set(u.contactInboxId, {
      contactId: u.contactId,
      newestMessageAt: u.newestMessageAt,
      oldestMessageAt: u.oldestMessageAt,
      newestIncomingMessageAt: u.newestIncomingMessageAt,
    })
    return
  }
  if (existing.newestMessageAt < u.newestMessageAt) {
    existing.newestMessageAt = u.newestMessageAt
  }
  if (existing.oldestMessageAt > u.oldestMessageAt) {
    existing.oldestMessageAt = u.oldestMessageAt
  }
  if (
    u.newestIncomingMessageAt &&
    (!existing.newestIncomingMessageAt ||
      existing.newestIncomingMessageAt < u.newestIncomingMessageAt)
  ) {
    existing.newestIncomingMessageAt = u.newestIncomingMessageAt
  }
}

/** Fold one update into the per-Conversation map: newest timestamp and newest
 *  marker id advance independently of each other. */
const mergeConversationUpdate = (
  map: Map<string, ConversationMerge>,
  u: CoexistActivityUpdate,
): void => {
  const existing = map.get(u.conversationId)
  if (!existing) {
    map.set(u.conversationId, {
      newestMessageAt: u.newestMessageAt,
      aiMarkerMessageId: u.aiMarkerMessageId,
      firstCustomerMessageAt: u.firstCustomerMessageAt,
    })
    return
  }
  if (
    u.newestMessageAt &&
    (!existing.newestMessageAt || existing.newestMessageAt < u.newestMessageAt)
  ) {
    existing.newestMessageAt = u.newestMessageAt
  }
  existing.aiMarkerMessageId = maxNumericId(
    existing.aiMarkerMessageId,
    u.aiMarkerMessageId,
  )
  existing.firstCustomerMessageAt = earlierOf(
    existing.firstCustomerMessageAt,
    u.firstCustomerMessageAt,
  )
}

/**
 * Bump activity timestamps (and the AI-context marker, when the caller set
 * `aiMarkerMessageId` on its rows) for a whole bulk in ONE statement per
 * table (not two+ queries per contact in the import loop). In coexist these
 * columns must mirror the newest API-provided message time, not the sync
 * worker's wall clock:
 *
 *   - ContactInbox.firstInteractionAt: set once from the oldest message.
 *   - ContactInbox.createdAt / Contact.createdAt: moved back to the oldest
 *     message, so a synced contact is dated from the first time they chatted
 *     with the page rather than from when the sync ran (backdate-only, so
 *     chunks that arrive newest-first converge on the true first message).
 *   - ContactInbox.lastMessageAt: set from the newest message.
 *   - ContactInbox.lastIncomingMessageAt: advance from the newest incoming
 *     message only; outgoing history must not move this field.
 *   - Conversation.lastActivityAt: set from the newest message.
 *   - Conversation.aiContextLastMessageId: advance to `aiMarkerMessageId`
 *     (rows where the caller left it null leave the marker untouched).
 *
 * Rows with a null `newestMessageAt`/`oldestMessageAt` (every message in that
 * update used `fallbackCreatedAt`) skip the ContactInbox tracking bump — a
 * row can exist purely to carry `aiMarkerMessageId` — but still reach the
 * Conversation update so the marker still advances.
 *
 * The conversation UPDATE routes through `conversationService` (not a raw
 * SQL execute) so it gets the same advance-only, NULL-guarded semantics for
 * both columns plus the required cache invalidation. Failures must
 * propagate: otherwise a coexist run can be marked succeeded while these
 * denormalized activity columns remain null or stuck at row-creation time.
 */
export const applyCoexistActivityUpdates = async (
  updates: CoexistActivityUpdate[],
  options: { workspaceId: string },
): Promise<void> => {
  if (updates.length === 0) {
    return
  }

  // Dedup by id, keeping the newest ts (and newest marker id). ids are
  // unique per contact within a batch, but a resumed/overlapping batch could
  // repeat one — and a duplicate join key in VALUES would update the row
  // twice with no defined winner.
  const newestByContactInbox = new Map<string, ContactInboxMerge>()
  const newestByConversation = new Map<string, ConversationMerge>()
  for (const u of updates) {
    mergeContactInboxUpdate(newestByContactInbox, u)
    mergeConversationUpdate(newestByConversation, u)
  }

  // A contact can own several contact inboxes in one batch (one per
  // channel thread); its creation time is the oldest across all of them.
  const oldestByContact = new Map<string, Date>()
  for (const update of newestByContactInbox.values()) {
    const current = oldestByContact.get(update.contactId)
    if (!current || current > update.oldestMessageAt) {
      oldestByContact.set(update.contactId, update.oldestMessageAt)
    }
  }

  // The three writes touch disjoint tables from disjoint maps — run in parallel.
  await Promise.all([
    newestByContactInbox.size > 0
      ? contactInboxService.bulkUpdateTracking({
          rows: [...newestByContactInbox.entries()].map(([id, update]) => ({
            contactInboxId: id,
            contactId: update.contactId,
            workspaceId: options.workspaceId,
            firstInteractionAt: update.oldestMessageAt,
            lastMessageAt: update.newestMessageAt,
            lastIncomingMessageAt: update.newestIncomingMessageAt,
            createdAt: update.oldestMessageAt,
          })),
        })
      : Promise.resolve(),
    oldestByContact.size > 0
      ? contactService.backdateCreatedAt({
          workspaceId: options.workspaceId,
          rows: [...oldestByContact.entries()].map(
            ([contactId, createdAt]) => ({ contactId, createdAt }),
          ),
        })
      : Promise.resolve(),
    newestByConversation.size > 0
      ? conversationService.bulkAdvanceActivityAndAiContextMarker({
          workspaceId: options.workspaceId,
          rows: [...newestByConversation.entries()].map(
            ([conversationId, v]) => ({
              conversationId,
              newestMessageAt: v.newestMessageAt,
              aiMarkerMessageId: v.aiMarkerMessageId,
              firstCustomerMessageAt: v.firstCustomerMessageAt,
            }),
          ),
        })
      : Promise.resolve(),
  ])
}

const isValidDate = (date: Date | undefined): date is Date =>
  date instanceof Date && Number.isFinite(date.getTime())

/**
 * How far before the oldest pulled message a stored copy is looked for. A copy
 * the live webhook stored is stamped at receipt, at or after the provider's
 * send time; the margin covers clock skew between the two.
 */
const STORED_COPY_LOOKBACK_MS = 24 * 60 * 60 * 1000

/**
 * How long a message's live copy may still be on its way: the provider lists a
 * message before its webhook is stored, so a pull that young cannot tell a
 * missing message from one being stored right now (whose copy would then land
 * twice, at two different times).
 */
const LIVE_DELIVERY_GRACE_MS = 20_000

/**
 * Leaves out the pulled messages this contact inbox already stores, and keeps
 * the rest after the stored messages they follow; a message sent too recently
 * to know is left to its live delivery. The insert arbiter is
 * `(contactInboxId, sourceId, createdAt)`, and a live copy carries the receipt
 * time (milliseconds) while the history carries the provider's send time
 * (seconds), so the arbiter alone would store a message twice. For the same
 * reason a reply sent a second after a live message can carry an earlier time
 * than that message's receipt, and would sort above it: such a reply is
 * stamped just after the latest stored message sent before it.
 */
const reconcileWithStoredCopies = async (
  repository: IMessageRepository,
  props: {
    workspaceId: string
    contactInboxId: string
    messages: HistoricalMessage[]
  },
): Promise<{
  missing: HistoricalMessage[]
  /** Each already stored copy of a pulled message, with when it was persisted (`createdAtText` is exact to the microsecond, a `Date` is not). */
  storedBySourceId: Map<string, StoredMessageSourceRow>
}> => {
  const { messages } = props
  const sentTimes = messages
    .map((msg) => msg.createdAt)
    .filter(isValidDate)
    .map((date) => date.getTime())
  const oldestSentAt =
    sentTimes.length > 0 ? Math.min(...sentTimes) : Date.now()
  const stored = await repository.findManyBySourceIds({
    workspaceId: props.workspaceId,
    contactInboxIds: [props.contactInboxId],
    sourceIds: messages.map((msg) => msg.sourceId),
    sinceTime: new Date(oldestSentAt - STORED_COPY_LOOKBACK_MS),
    consistentRead: true,
  })
  const storedBySourceId = new Map(
    stored.flatMap((row): [string, StoredMessageSourceRow][] =>
      row.sourceId ? [[row.sourceId, row]] : [],
    ),
  )
  // Each stored copy found in this pull: when it was sent, when it was stamped.
  const storedCopies = messages.flatMap((msg) => {
    const stored = storedBySourceId.get(msg.sourceId)
    return stored && isValidDate(msg.createdAt)
      ? [
          {
            sentAt: msg.createdAt.getTime(),
            storedAt: stored.createdAt.getTime(),
          },
        ]
      : []
  })
  const deliveredBefore = Date.now() - LIVE_DELIVERY_GRACE_MS
  const missing = messages.filter(
    (msg) =>
      !(
        storedBySourceId.has(msg.sourceId) ||
        (isValidDate(msg.createdAt) &&
          msg.createdAt.getTime() > deliveredBefore)
      ),
  )
  // Oldest first, so each moved message is kept after the ones moved before it.
  const byTime = missing
    .filter((msg): msg is HistoricalMessage & { createdAt: Date } =>
      isValidDate(msg.createdAt),
    )
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
  const movedTo = new Map<HistoricalMessage, Date>()
  let lastMovedAt = Number.NEGATIVE_INFINITY
  for (const msg of byTime) {
    const sentAt = msg.createdAt.getTime()
    // `<=`: the provider's seconds cannot order two messages of one second,
    // and a stored one (the customer's) is the one being answered.
    const followedStoredAt = Math.max(
      ...storedCopies
        .filter((copy) => copy.sentAt <= sentAt)
        .map((copy) => copy.storedAt),
    )
    const at = Math.max(sentAt, followedStoredAt + 1, lastMovedAt + 1)
    if (at !== sentAt) {
      movedTo.set(msg, new Date(at))
      lastMovedAt = at
    }
  }
  return {
    missing: missing.map((msg) => {
      const at = movedTo.get(msg)
      return at ? { ...msg, createdAt: at } : msg
    }),
    storedBySourceId,
  }
}

/**
 * Phase 2 of Coexist historical sync: bulk-insert messages for one resolved
 * Contact/ContactInbox/Conversation triple. Idempotent via the
 * (contactInboxId, sourceId) unique constraint — retries never duplicate rows.
 *
 * Chunks INSERTs at 1000 rows to stay under the Postgres 65535-param limit.
 * On a Message PK collision (rare sourceId-hash clash at the same second),
 * regenerates IDs from the factory (which probes to a free slot) and retries.
 *
 * When `contactEnrichment` is provided (phone/email discovered while scanning
 * message bodies), COALESCE-fills the parent Contact row in the same tx so
 * downstream UI sees the enrichment atomically with the new messages.
 */
export const bulkImportMessages = async (props: {
  workspaceId: string
  runId: string
  contactInboxId: string
  contactId: string
  conversationId: string
  messages: HistoricalMessage[]
  contactEnrichment?: { phoneNumber?: string; email?: string }
  /**
   * Optional shared ID factory. Phase 2 of Messenger sync creates ONE factory
   * per run and passes it to every per-conv `bulkImportMessages` call so the
   * seq counter is shared across convs — without this, two messages from
   * different convs that share a `created_time` (sub-second resolution from
   * Graph) would emit the same ID and hit the unique PK retry path.
   */
  idFactory?: HistoricalIdFactory
}): Promise<BulkImportMessagesResult> => {
  const {
    workspaceId,
    runId,
    contactInboxId,
    contactId,
    conversationId,
    messages: pulledMessages,
    contactEnrichment,
    idFactory,
  } = props

  const empty: BulkImportMessagesResult = {
    importedMessages: 0,
    skippedMessages: 0,
    insertedAttachmentIds: [],
    newestMessageAt: null,
    oldestMessageAt: null,
    newestIncomingMessageAt: null,
    newestMessageId: null,
    firstCustomerMessageAt: null,
  }

  const hasEnrichment =
    contactEnrichment != null &&
    Boolean(contactEnrichment.phoneNumber || contactEnrichment.email)

  if (pulledMessages.length === 0 && !hasEnrichment) {
    return empty
  }

  const repository =
    pulledMessages.length > 0 ? await createMessageRepository() : null
  const reconciled = repository
    ? await reconcileWithStoredCopies(repository, {
        workspaceId,
        contactInboxId,
        messages: pulledMessages,
      })
    : null
  const messages = reconciled?.missing ?? pulledMessages

  const makeMessageId = idFactory ?? createHistoricalIdFactory()
  const insertedAttachmentIds: string[] = []

  const messagesWithApiTime = messages.filter(
    (msg): msg is HistoricalMessage & { createdAt: Date } =>
      isValidDate(msg.createdAt),
  )

  // Map message.sourceId → its attachments[] so post-insert we can resolve
  // each inserted Message row to the right Attachment payload.
  const attachmentsBySourceId = new Map<
    string,
    NonNullable<IncomingMessage["attachments"]>
  >()
  for (const msg of messages) {
    if (msg.attachments && msg.attachments.length > 0) {
      attachmentsBySourceId.set(msg.sourceId, msg.attachments)
    }
  }

  // Build message inputs with deterministic snowflake IDs.
  const fallbackCreatedAt = new Date()
  const messageInputs: CreateMessageInput[] = messages.map((msg) => {
    const isOutgoing = msg.messageType === "outgoing"
    const createdAt = isValidDate(msg.createdAt)
      ? msg.createdAt
      : fallbackCreatedAt
    return {
      id: makeMessageId(createdAt, msg.sourceId, contactInboxId),
      conversationId,
      contactInboxId,
      senderType: isOutgoing ? "user" : "contact",
      workspaceId,
      sourceId: msg.sourceId,
      senderId: isOutgoing ? null : contactId,
      messageType: msg.messageType,
      text: msg.text,
      contentType: msg.contentType,
      contentAttributes: msg.contentAttributes,
      createdAt,
    }
  })

  // Insert messages via repository — always shard-aware (ShardedMessageRepository).
  // A PK `(id, createdAt)` collision (a rare 14-bit id-hash clash with a row
  // already in the DB) is NOT caught by bulkCreate's arbiter onConflictDoNothing
  // on (contactInboxId, sourceId, createdAt), so it surfaces as 23505. It is
  // resolved by `convergePkCollisions`, which re-mints ONLY the colliding rows
  // until they find a free slot; genuine duplicates are still swallowed by the
  // arbiter.
  //
  // Atomicity trade-off: bulkCreate runs outside any transaction wrapping the
  // surrounding conversation/contactInbox updates. A crash mid-batch leaves
  // partial rows in the message table; re-running the import is safe because
  // onConflictDoNothing deduplicates by (contactInboxId, sourceId[, createdAt]).
  // Full transactional atomicity would require cross-shard coordination and is
  // explicitly not supported here.
  let insertedRows: { id: string; sourceId: string | null }[] = []
  if (repository && messageInputs.length > 0) {
    try {
      insertedRows = await repository.bulkCreate(messageInputs)
    } catch (err) {
      // A non-PK failure is a real error — surface the exact constraint/detail
      // and rethrow.
      if (!isUniqueMessagePkViolation(err)) {
        logger.error(
          {
            runId,
            total: messageInputs.length,
            dbCause: describeDatabaseError(err),
            sampleIds: messageInputs.slice(0, 5).map((m) => m.id),
          },
          "[coexist] Message bulkCreate failed",
        )
        throw err
      }
      // A PK collision is an anticipated, self-healing condition. Converge by
      // re-minting only the colliding rows (see convergePkCollisions) instead of
      // reshuffling the whole batch — the latter just traded one collision for
      // another and never converged.
      logger.warn(
        {
          runId,
          total: messageInputs.length,
          dbCause: describeDatabaseError(err),
        },
        "[coexist] Message PK collision — re-minting colliding rows and retrying",
      )
      insertedRows = await convergePkCollisions(
        repository,
        messageInputs,
        makeMessageId,
        contactInboxId,
        runId,
      )
    }
  }

  const importedMessages = insertedRows.length
  const skippedMessages = pulledMessages.length - importedMessages

  const insertedMessageBySourceId = new Map<string, string>()
  for (const row of insertedRows) {
    if (row.sourceId) {
      insertedMessageBySourceId.set(row.sourceId, row.id)
    }
  }

  // Build messageCreatedAt lookup so attachments can be routed to the correct
  // DB (shard requires messageCreatedAt as partition key; main DB ignores it).
  const messageCreatedAtBySourceId = new Map<string, Date>()
  for (const input of messageInputs) {
    if (input.sourceId) {
      messageCreatedAtBySourceId.set(input.sourceId, input.createdAt as Date)
    }
  }

  // Contact enrichment — routed through the repository so it gets the exact
  // same COALESCE/WHERE-guarded semantics in its own main-DB transaction.
  if (hasEnrichment && contactEnrichment) {
    const filled = await contactRepository.enrichIfNull({
      contactId,
      phoneNumber: contactEnrichment.phoneNumber,
      email: contactEnrichment.email,
    })
    if (filled) {
      await contactService.invalidateAfterCommittedWrite({
        workspaceId,
        id: contactId,
      })
    }
  }

  // Insert Attachment rows for newly-inserted messages only via repository so
  // they land in the same DB as the messages. Previously these were inserted
  // via a direct tx.insert(), which broke when Message rows lived in a shard.
  if (attachmentsBySourceId.size > 0 && repository) {
    const attachmentRows: BulkCreateAttachmentInput[] = []
    for (const [sourceId, atts] of attachmentsBySourceId) {
      const messageId = insertedMessageBySourceId.get(sourceId)
      if (!messageId) {
        continue
      }
      const messageCreatedAt = messageCreatedAtBySourceId.get(sourceId)
      if (!messageCreatedAt) {
        continue
      }
      for (const att of atts) {
        attachmentRows.push({
          id: createId(),
          workspaceId,
          conversationId,
          messageId,
          messageCreatedAt,
          sourceId: att.sourceId,
          fileType: att.fileType,
          mimeType: att.mimeType,
          originPath: att.originPath,
          size: att.size,
          width: att.width ?? undefined,
          height: att.height ?? undefined,
          name: att.name,
          keepOriginal: toKeepOriginal(att),
        })
      }
    }
    if (attachmentRows.length > 0) {
      const insertedAtt = await repository.bulkCreateAttachments(attachmentRows)
      for (const r of insertedAtt) {
        insertedAttachmentIds.push(r.id)
      }
    }
  }

  // Newest API-provided message times. Activity-timestamp bumps are NOT done
  // here — the caller batches them once per table via
  // applyCoexistActivityUpdates. Messages with no valid API timestamp are still
  // inserted with a persistence fallback, but never drive activity timestamps.
  const newestMessageAt = messagesWithApiTime.reduce<Date | null>(
    (max, m) => (!max || m.createdAt > max ? m.createdAt : max),
    null,
  )
  const oldestMessageAt = messagesWithApiTime.reduce<Date | null>(
    (min, m) => (!min || m.createdAt < min ? m.createdAt : min),
    null,
  )
  const newestIncomingMessageAt = messagesWithApiTime.reduce<Date | null>(
    (max, m) =>
      m.messageType === "incoming" && (!max || m.createdAt > max)
        ? m.createdAt
        : max,
    null,
  )

  // Independent of `newestMessageAt` — computed from ALL insertedRows so a
  // message inserted with `fallbackCreatedAt` (no valid API timestamp) still
  // counts for the AI-context marker. See `maxMessageId` doc comment.
  const newestMessageId = maxMessageId(insertedRows)

  // The first-customer marker uses the persisted `createdAt` of every row the
  // pull covers, the copies found already stored included: a retry after a
  // crash between the insert and the batched activity write must report it.
  // A message left to its live delivery is stored nowhere yet and is skipped.
  const firstCustomerMessageAt = pulledMessages.reduce<string | null>(
    (earliest, msg) => {
      const insertedAt = msg.sourceId
        ? messageCreatedAtBySourceId.get(msg.sourceId)
        : undefined
      // A stored copy keeps its exact stored time; a row this call inserted
      // carries the millisecond `Date` it was inserted with.
      const persistedAt = msg.sourceId
        ? (reconciled?.storedBySourceId.get(msg.sourceId)?.createdAtText ??
          (insertedAt ? toUtcMicrosText(insertedAt) : undefined))
        : undefined
      return msg.messageType !== "outgoing" && persistedAt
        ? earlierOf(earliest, persistedAt)
        : earliest
    },
    null,
  )

  // The chunk is stored: conversation starts of the contact inbox, those of
  // the 7 days after the chunk included, are re-derived. The range is the
  // stored times of the messages inserted, fallback times included.
  const storedTimes = messages.flatMap((msg) => {
    const storedAt = messageCreatedAtBySourceId.get(msg.sourceId)
    return storedAt && insertedMessageBySourceId.has(msg.sourceId)
      ? [storedAt.getTime()]
      : []
  })
  if (storedTimes.length > 0) {
    await enqueueAdsAttributionRecount({
      workspaceId,
      contactInboxId,
      from: new Date(Math.min(...storedTimes)),
      to: new Date(Math.max(...storedTimes) + CONVERSATION_QUIET_MS),
    })
  }

  return {
    importedMessages,
    skippedMessages,
    insertedAttachmentIds,
    newestMessageAt,
    oldestMessageAt,
    newestIncomingMessageAt,
    newestMessageId,
    firstCustomerMessageAt,
  }
}
