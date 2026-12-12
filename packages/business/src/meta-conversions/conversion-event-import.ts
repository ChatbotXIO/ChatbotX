import type {
  ConversionEventImportFailureCode,
  ConversionEventImportMeta,
  ConversionEventImportReason,
  OrderEventDedup,
} from "@chatbotx.io/database/partials"
import type { DestinationContactInboxRow } from "@chatbotx.io/database/repositories"
import {
  contactInboxRepository,
  contactRepository,
} from "@chatbotx.io/database/repositories"
import { CONTACT_INFO_IDENTITY_CHANNELS } from "@chatbotx.io/utils/contact-identifier"
import {
  type MetaCapiActionSource,
  metaCapiOrderIdSchema,
} from "@chatbotx.io/utils/meta-capi"
import { metaOrderOccurrence } from "../conversions/order-occurrence"
import { workspaceService } from "../workspace/service"
import {
  type BulkEventRow,
  type BulkRowOutcome,
  enqueueWaiting,
  previewEventRows,
  storeEventRows,
} from "./bulk-store"
import { capiEventRequiresCtwaClid } from "./channel-policy"
import { createStoreCurrencyReader } from "./default-currency"
import { listMetaDestinations, type MetaDestination } from "./destination"
import {
  type MetaConversionsErrorBody,
  MetaConversionsRequestError,
  metaConversionsErrorBody,
  orderEventAlreadySentMessage,
} from "./errors"
import { resolveEventKind } from "./event-kind"
import { importEventKey, resolveImportEventName } from "./event-names"
import {
  conversionImportFailures,
  conversionImportRowErrorBody,
} from "./import-error-table"
import { resolveMoney } from "./money-fields"
import {
  classifyCustomer,
  hashPlainIdentifiers,
  type ResolvedCustomer,
} from "./offline-customer"
import {
  loadOrderFieldsByNumber,
  type OrderEventFields,
  occurrenceTimeOf,
} from "./order-fields"
import {
  computeRequestHashes,
  deriveEventId,
  type RequestHashes,
} from "./request-hash"
import { type SendCapacityOptions, sendQueueHasRoom } from "./send-queue"
import { externalEventSourceKey } from "./source-key"

/** One validated row of the file; the worker's extractor builds it from the cells. */
export type ConversionEventImportRow = {
  /** The row's number in the file (the header is row 1). */
  rowNumber: number
  /** The file's own id for the event; makes a re-upload idempotent. */
  eventId?: string
  /** The event cell, or none when the file has no event column. */
  eventName?: string
  /** Absent only on a row that names a ChatbotX order: the time then comes from the order (`occurrenceTimeOf`). */
  occurredAt?: Date
  /** The customer's id on the destination's channel (PSID, IGSID, wa_id). */
  psid?: string
  phone?: string
  email?: string
  orderId?: string
  /** The ChatbotX order number (`Order.number`) the row reports; its sale goes through the order de-dup. */
  orderNumber?: number
  /** A plain decimal such as `19.99`. */
  value?: string
  currency?: string
}

/**
 * The send queue is congested: nothing of this batch was stored. The run stops
 * and requeues itself; a re-run replays the rows already stored.
 */
export class ConversionImportCongestedError extends Error {
  constructor() {
    super("The send queue is congested")
    this.name = "ConversionImportCongestedError"
  }
}

/** What became of one row, in the order the rows were given. */
export type ConversionEventImportRowOutcome = {
  rowNumber: number
  reason: ConversionEventImportReason
  /** Why the row was not stored; absent for a stored row. */
  error?: MetaConversionsErrorBody
}

type ImportSettings = Pick<
  ConversionEventImportMeta,
  | "defaultEventName"
  | "defaultCurrency"
  | "allowDuplicates"
  | "dryRun"
  | "matchContactsByEmailOrPhone"
>

/** Everything a run of one import shares between its batches. */
export type ConversionEventImportContext = {
  importId: string
  /** The claim of the run: every write of a batch is refused once another run owns the import. */
  claimToken: string
  workspaceId: string
  /** Who started the import; stamped on the stored events. */
  userId: string | null
  destination: MetaDestination
  targetCountry: string | null
  /** The workspace's de-dup setting when the run started; the store re-reads it under the destination lock. */
  orderEventDedup: OrderEventDedup
  settings: ImportSettings
  now: Date
  /** The store currency, read once and only when a row needs it. */
  storeCurrency: () => Promise<string>
  /** Override of the send-queue backlog limit (tests); the default lives in `send-queue.ts`. */
  backpressure?: SendCapacityOptions
  /** Source keys already used by this run: a repeat inside the file is a duplicate. */
  seenSourceKeys: Set<string>
  /** Order occurrences (`orderId:event`) already taken by this run: a repeat inside the file is refused like the ledger would. */
  seenOrderOccurrences: Set<string>
}

export type PrepareConversionEventImportResult =
  | { ok: true; context: ConversionEventImportContext }
  | {
      ok: false
      reason: string
      code: Exclude<
        ConversionEventImportFailureCode,
        "importFailed" | "importTooManyRows"
      >
    }

/** Loads what every batch of the import needs; refuses when the destination is gone or disconnected. */
export async function prepareConversionEventImport(input: {
  importId: string
  claimToken: string
  workspaceId: string
  userId: string | null
  inboxId: string
  settings: ImportSettings
}): Promise<PrepareConversionEventImportResult> {
  const destination = (await listMetaDestinations(input.workspaceId)).find(
    (candidate) => candidate.inboxId === input.inboxId,
  )
  if (!destination) {
    return {
      ok: false,
      reason: conversionImportFailures.destinationGone,
      code: "destinationGone",
    }
  }
  if (destination.connection !== "connected") {
    return {
      ok: false,
      reason: conversionImportFailures.destinationNotConnected,
      code: "destinationNotConnected",
    }
  }
  const workspace = await workspaceService.findById({ id: input.workspaceId })
  return {
    ok: true,
    context: {
      importId: input.importId,
      claimToken: input.claimToken,
      workspaceId: input.workspaceId,
      userId: input.userId,
      destination,
      targetCountry: workspace.targetCountry,
      orderEventDedup: workspace.orderEventDedup,
      settings: input.settings,
      now: new Date(),
      storeCurrency: createStoreCurrencyReader(input.workspaceId),
      seenSourceKeys: new Set(),
      seenOrderOccurrences: new Set(),
    },
  }
}

type CustomerOutcome =
  | { ok: true; customer: ResolvedCustomer }
  | {
      ok: false
      reason: ConversionEventImportReason
      error: MetaConversionsErrorBody
    }

const refused = (
  reason: ConversionEventImportReason,
  error: MetaConversionsErrorBody,
): {
  ok: false
  reason: ConversionEventImportReason
  error: MetaConversionsErrorBody
} => ({
  ok: false,
  reason,
  error,
})

type ContactRow = {
  id: string
  email: string | null
  phoneNumber: string | null
}

type BatchMatches = {
  /** Chats of the destination by the channel-side id the file carries. */
  byPsid: ReadonlyMap<string, DestinationContactInboxRow>
  /** The newest chat of each contact on the destination. */
  chatByContact: ReadonlyMap<string, DestinationContactInboxRow>
  contactByEmail: ReadonlyMap<string, ContactRow>
  contactByPhone: ReadonlyMap<string, ContactRow>
}

type Identified = Awaited<ReturnType<typeof hashPlainIdentifiers>>

/**
 * Looks up the whole batch with three queries at most: chats by channel-side id,
 * contacts by email / phone, and the newest chat of each of those contacts. A
 * WhatsApp chat without a click-to-WhatsApp click cannot carry a messaging event,
 * so it is not a match (the row falls back to an in-store sale).
 *
 * Emails are matched the way every contact lookup does (`email IN (...)` on the
 * workspace index, no `lower()`): contacts store the lower-cased address, so the
 * file's email is looked up lower-cased, and as typed when that differs.
 */
async function loadMatches(
  context: ConversionEventImportContext,
  rows: readonly ConversionEventImportRow[],
  identified: readonly Identified[],
): Promise<BatchMatches> {
  const { destination, workspaceId } = context
  const requireCtwaClid = capiEventRequiresCtwaClid(
    destination.channel,
    "business_messaging",
  )
  const emails = new Set<string>()
  const phones = new Set<string>()
  // A member without `emailAndPhone` never has a guess confirmed: no lookup by
  // the file's emails / phones, nor by its channel ids on a channel whose id IS
  // a phone or an address (WhatsApp's wa_id), so no row can match through them.
  const mayMatchContacts =
    context.settings.matchContactsByEmailOrPhone !== false
  const mayMatchSourceIds =
    mayMatchContacts ||
    !CONTACT_INFO_IDENTITY_CHANNELS.includes(destination.channel)
  for (const [index, result] of identified.entries()) {
    if (result.ok && mayMatchContacts) {
      if (result.normalized.email) {
        emails.add(result.normalized.email)
        const typed = rows[index]?.email?.trim()
        if (typed) {
          emails.add(typed)
        }
      }
      if (result.normalized.phone) {
        phones.add(result.normalized.phone)
      }
    }
  }
  const [chats, contacts] = await Promise.all([
    contactInboxRepository.listForDestinationBySourceIds({
      workspaceId,
      inboxId: destination.inboxId,
      sourceIds: mayMatchSourceIds
        ? [...new Set(rows.flatMap((row) => row.psid ?? []))]
        : [],
      requireCtwaClid,
    }),
    contactRepository.listByIdentities({
      workspaceId,
      ids: [],
      emails: [...emails],
      phoneNumbers: [...phones],
    }),
  ])
  const chatsByContact =
    await contactInboxRepository.listNewestForDestinationByContacts({
      workspaceId,
      inboxId: destination.inboxId,
      contactIds: contacts.map((contact) => contact.id),
      requireCtwaClid,
    })
  return {
    byPsid: new Map(chats.map((chat) => [chat.sourceId ?? "", chat])),
    chatByContact: new Map(
      chatsByContact.map((chat) => [chat.contactId, chat]),
    ),
    contactByEmail: new Map(
      contacts.flatMap((contact) =>
        contact.email ? [[contact.email.toLowerCase(), contact] as const] : [],
      ),
    ),
    contactByPhone: new Map(
      contacts.flatMap((contact) =>
        contact.phoneNumber ? [[contact.phoneNumber, contact] as const] : [],
      ),
    ),
  }
}

/**
 * Who the row's customer is: the chat the channel-side id names, else the chat of
 * the contact its email / phone names; the offline route's own rule
 * (`classifyCustomer`) then decides chat or in-store; nobody identifiable is
 * `identityNotFound`.
 */
async function matchCustomer(
  row: ConversionEventImportRow,
  identified: Identified,
  matches: BatchMatches,
): Promise<CustomerOutcome> {
  if (!identified.ok) {
    return refused("invalid", identified.error)
  }
  const { normalized } = identified
  const contact =
    (normalized.email
      ? matches.contactByEmail.get(normalized.email)
      : undefined) ??
    (normalized.phone
      ? matches.contactByPhone.get(normalized.phone)
      : undefined)
  const chat =
    (row.psid ? matches.byPsid.get(row.psid) : undefined) ??
    (contact ? matches.chatByContact.get(contact.id) : undefined)
  const classified = await classifyCustomer({
    hashed: identified.hashed,
    chat,
    contact,
  })
  return classified.ok
    ? classified
    : refused("identityNotFound", classified.error)
}

const EVENT_ID_PATTERN = /^[\w.:-]+$/
const MAX_EVENT_ID_LENGTH = 128

type EventIdResult =
  | { ok: true; eventId: string }
  | { ok: false; error: MetaConversionsErrorBody }

/**
 * The idempotency key of a row. "Allow duplicates" derives it from the import and
 * the row (a re-run of the same import is a replay, a second import a new event).
 * Otherwise it is the file's own Event ID, else a hash of order, event and time;
 * a row with neither has no stable identity and is refused. `eventKey` names the
 * event the way every spelling of it does (see `importEventKey`).
 */
async function resolveEventId(
  context: ConversionEventImportContext,
  row: DatedRow,
  eventKey: string,
): Promise<EventIdResult> {
  if (context.settings.allowDuplicates) {
    return { ok: true, eventId: `imp-${context.importId}-${row.rowNumber}` }
  }
  const explicit = row.eventId?.trim()
  if (explicit) {
    // An id with characters a job id cannot carry is hashed, never dropped.
    if (
      explicit.length <= MAX_EVENT_ID_LENGTH &&
      EVENT_ID_PATTERN.test(explicit)
    ) {
      return { ok: true, eventId: explicit }
    }
    const { eventId } = await deriveEventId({
      resourceId: context.destination.metaResourceId,
      orderIdentifier: `eventId:${explicit}`,
      eventKey: "",
    })
    return { ok: true, eventId }
  }
  if (row.orderId) {
    const { eventId } = await deriveEventId({
      resourceId: context.destination.metaResourceId,
      orderIdentifier: `order:${row.orderId.trim()}`,
      eventKey: `${eventKey}:${row.occurredAt.toISOString()}`,
    })
    return { ok: true, eventId }
  }
  return {
    ok: false,
    error: metaConversionsErrorBody("eventIdentityRequired"),
  }
}

/** A row whose event time is known: its own, or the one derived from its order. */
type DatedRow = ConversionEventImportRow & { occurredAt: Date }

export type PreparedRow = {
  row: DatedRow
  customer: ResolvedCustomer
  actionSource: MetaCapiActionSource
  eventName: string
  value: string | null
  currency: string | null
  orderId: string | null
  /** Product ids and lines of the named order, as the offline API sends them; null without an order. */
  contentIds: string[] | null
  contents: OrderEventFields["contents"]
  /** `Order.id` of the ChatbotX order the row names; null for a free-text order id or none. */
  storeOrderId: string | null
  sourceKey: string
  hashes: RequestHashes
}

export type PrepareRowResult =
  | { ok: true; prepared: PreparedRow }
  | {
      ok: false
      reason: ConversionEventImportReason
      error: MetaConversionsErrorBody
    }

/**
 * Validates one row against what its customer kind allows; no write. A chat
 * customer whose event cannot go as a chat event (past the chat window, or a name
 * only an in-store sale allows) falls back to an in-store sale when the customer
 * has an email or phone (`resolveEventKind`); the row is then counted as offline.
 */
async function prepareRow(
  context: ConversionEventImportContext,
  row: ConversionEventImportRow,
  customerResult: CustomerOutcome,
  orders: ReadonlyMap<number, OrderEventFields>,
): Promise<PrepareRowResult> {
  if (!customerResult.ok) {
    return customerResult
  }
  const order =
    row.orderNumber === undefined ? undefined : orders.get(row.orderNumber)
  if (row.orderNumber !== undefined && !order) {
    return refused("orderNotFound", metaConversionsErrorBody("orderNotFound"))
  }
  const rawName = row.eventName ?? context.settings.defaultEventName
  if (!rawName) {
    return refused("invalid", conversionImportRowErrorBody("eventNameMissing"))
  }
  // A free order has no amount to report.
  const orderValue = order && Number(order.value) > 0 ? order : undefined
  // The row's own time, else when the named order's occurrence happened (as the
  // offline API does). With neither there is no stable time to key the event on.
  const occurredAt =
    row.occurredAt ??
    (order ? occurrenceTimeOf(order, importEventKey(rawName)) : undefined)
  if (!occurredAt) {
    return refused("invalid", conversionImportRowErrorBody("eventTimeUnknown"))
  }
  const dated: DatedRow = { ...row, occurredAt }
  const kind = resolveEventKind({
    customer: customerResult.customer,
    resolveName: (actionSource) =>
      resolveImportEventName({ rawName, actionSource }),
    occurredAt,
    now: context.now,
  })
  if (!kind.ok) {
    return refused(kind.reason, kind.error)
  }
  const { customer, actionSource, eventName } = kind

  const money = await resolveMoney({
    value: row.value ?? orderValue?.value,
    currency: row.currency ?? (row.value ? undefined : orderValue?.currency),
    defaultCurrency: context.settings.defaultCurrency,
    storeCurrency: context.storeCurrency,
    eventName,
  })
  if (!money.ok) {
    return refused("invalid", money.error)
  }
  // The row's own id wins; a ChatbotX order supplies its number when the row has none.
  const externalOrderId = row.orderId ?? order?.orderId
  const orderId = externalOrderId
    ? metaCapiOrderIdSchema.safeParse(externalOrderId)
    : null
  if (orderId && !orderId.success) {
    return refused("invalid", metaConversionsErrorBody("orderIdInvalid"))
  }

  const eventId = await resolveEventId(
    context,
    { ...dated, orderId: externalOrderId },
    importEventKey(rawName),
  )
  if (!eventId.ok) {
    return refused("invalid", eventId.error)
  }
  const sourceKey = externalEventSourceKey(
    context.destination.metaResourceId,
    eventId.eventId,
  )
  const hashes = await computeRequestHashes({
    channel: context.destination.channel,
    resourceId: context.destination.metaResourceId,
    eventName,
    actionSource,
    explicitOccurredAt: row.occurredAt ?? null,
    value: money.value,
    currency: money.currency,
    orderId: orderId?.success ? orderId.data : null,
    contactInboxId:
      customer.matchedAs === "chat" ? customer.contactInboxId : null,
    userData: customer.userData,
    contentIds: order?.contentIds ?? null,
    contents: order?.contents ?? null,
  })
  return {
    ok: true,
    prepared: {
      row: dated,
      customer,
      actionSource,
      eventName,
      value: money.value,
      currency: money.currency,
      orderId: orderId?.success ? orderId.data : null,
      contentIds: order?.contentIds ?? null,
      contents: order?.contents ?? null,
      storeOrderId: order?.id ?? null,
      sourceKey,
      hashes,
    },
  }
}

/**
 * Rows run through the import's own validation and matching, nothing stored and
 * no ledger read: what a batch and a sample send share. The lookups run once for
 * all rows (`loadMatches`, the order read), whatever their number; the result is
 * in the order the rows were given.
 */
export async function prepareConversionImportRows(
  context: ConversionEventImportContext,
  rows: readonly ConversionEventImportRow[],
): Promise<PrepareRowResult[]> {
  const identified = await Promise.all(
    rows.map((row) =>
      hashPlainIdentifiers(
        { email: row.email, phone: row.phone },
        context.targetCountry,
      ),
    ),
  )
  const [matches, orders] = await Promise.all([
    loadMatches(context, rows, identified),
    loadOrderFieldsByNumber({
      workspaceId: context.workspaceId,
      orderNumbers: rows.flatMap((row) => row.orderNumber ?? []),
    }),
  ])
  const results: PrepareRowResult[] = []
  for (const [index, row] of rows.entries()) {
    const identity = identified[index]
    const customer = identity
      ? await matchCustomer(row, identity, matches)
      : refused("invalid", metaConversionsErrorBody("customerRequired"))
    results.push(await prepareRow(context, row, customer, orders))
  }
  return results
}

/** A row that matched a chat keeps `source = 'import'`; one that did not is `offline`. Both carry `importId`. */
const toBulkRow = (
  context: ConversionEventImportContext,
  prepared: PreparedRow,
): BulkEventRow => {
  const { customer, row } = prepared
  const { destination } = context
  return {
    sourceKey: prepared.sourceKey,
    hashes: prepared.hashes,
    // A re-run of the same import is a replay either way (`imp-<import>-<row>`
    // lives as long as the import); only a key the file's own ids give is kept.
    reserveKey: !context.settings.allowDuplicates,
    toValues: (datasetId) => ({
      workspaceId: context.workspaceId,
      channel: destination.channel,
      integrationId: destination.integrationId,
      contactInboxId:
        customer.matchedAs === "chat" ? customer.contactInboxId : null,
      contactId: customer.matchedAs === "inStore" ? customer.contactId : null,
      eventName: prepared.eventName,
      actionSource: prepared.actionSource,
      currency: prepared.currency,
      contentType: prepared.contentIds ? "product" : null,
      contentIds: prepared.contentIds,
      contents: prepared.contents,
      orderId: prepared.orderId,
      storeOrderId: prepared.storeOrderId,
      value: prepared.value,
      source: customer.matchedAs === "chat" ? "import" : "offline",
      importId: context.importId,
      importRow: row.rowNumber,
      sourceKey: prepared.sourceKey,
      occurredAt: row.occurredAt,
      capiStatus: "pending",
      userData: customer.userData,
      createdById: context.userId,
      datasetId,
      requestHash: prepared.hashes.current,
    }),
  }
}

const duplicateError = (message?: string): MetaConversionsErrorBody =>
  metaConversionsErrorBody("idempotencyConflict", message)

/**
 * A stored row's result: created is a success of its kind. A row THIS import
 * already wrote (a restarted job reading the file again) counts as a success of
 * the kind it was stored as, whether the new run's hash agrees (a replay) or the
 * matching changed in between (a conflict), so the counters survive a restart. A
 * row held by another import, or by the same key with other content, is a
 * duplicate.
 */
function outcomeOf(
  context: ConversionEventImportContext,
  prepared: PreparedRow,
  stored: BulkRowOutcome,
): ConversionEventImportRowOutcome {
  const { rowNumber } = prepared.row
  if (stored.status === "disconnected") {
    throw new MetaConversionsRequestError("destinationNotConnected")
  }
  if (stored.status === "created") {
    return {
      rowNumber,
      reason: prepared.customer.matchedAs === "chat" ? "matched" : "offline",
    }
  }
  if (stored.status === "alreadySent") {
    return {
      rowNumber,
      reason: "duplicate",
      error: metaConversionsErrorBody(
        "orderEventAlreadySent",
        orderEventAlreadySentMessage(stored.alreadySent),
      ),
    }
  }
  if (stored.row?.importId === context.importId) {
    return {
      rowNumber,
      reason: stored.row.source === "import" ? "matched" : "offline",
    }
  }
  return {
    rowNumber,
    reason: "duplicate",
    error: duplicateError(
      stored.status === "replayed"
        ? "This event was already sent (Event ID or order, event and time)."
        : undefined,
    ),
  }
}

/**
 * Whether an earlier row of this run already took the row's (order, event) in
 * the `oncePerOrder` ledger. The store refuses the second row the same way; doing
 * it here keeps a dry run identical to the real run. Marks the occurrence taken.
 */
function repeatedOrderOccurrence(
  context: ConversionEventImportContext,
  prepared: PreparedRow,
): boolean {
  const target = metaOrderOccurrence({
    dedup: context.orderEventDedup,
    metaResourceId: context.destination.metaResourceId,
    source: prepared.customer.matchedAs === "chat" ? "import" : "offline",
    eventName: prepared.eventName,
    storeOrderId: prepared.storeOrderId,
  })
  if (!target) {
    return false
  }
  const key = `${prepared.storeOrderId}:${target.eventType}`
  if (context.seenOrderOccurrences.has(key)) {
    return true
  }
  context.seenOrderOccurrences.add(key)
  return false
}

/**
 * Validates, matches and stores one batch of rows (at most the pipeline's batch
 * size), with a constant number of queries whatever its size: three lookups for
 * matching, one transaction for the inserts, and the send jobs queued after it
 * commits, 100 per call. Every refusal is a per-row outcome; one bad row never
 * fails its neighbours. With `dryRun` nothing is stored or queued.
 *
 * Re-running the same file is safe: every row's key is deterministic, so a row
 * the first run stored is a replay of the same import and counts as a success
 * without a second send.
 */
export async function processConversionEventImportBatch(
  context: ConversionEventImportContext,
  rows: readonly ConversionEventImportRow[],
): Promise<ConversionEventImportRowOutcome[]> {
  const results = await prepareConversionImportRows(context, rows)

  const outcomes: ConversionEventImportRowOutcome[] = []
  const toStore: PreparedRow[] = []
  const position = new Map<number, number>()
  for (const [index, row] of rows.entries()) {
    const prepared =
      results[index] ??
      refused("invalid", metaConversionsErrorBody("customerRequired"))
    if (!prepared.ok) {
      outcomes[index] = {
        rowNumber: row.rowNumber,
        reason: prepared.reason,
        error: prepared.error,
      }
      continue
    }
    if (context.seenSourceKeys.has(prepared.prepared.sourceKey)) {
      outcomes[index] = {
        rowNumber: row.rowNumber,
        reason: "duplicate",
        error: conversionImportRowErrorBody("repeatedInFile"),
      }
      continue
    }
    const repeated = repeatedOrderOccurrence(context, prepared.prepared)
    if (repeated) {
      outcomes[index] = {
        rowNumber: row.rowNumber,
        reason: "duplicate",
        error: conversionImportRowErrorBody("orderRepeatedInFile"),
      }
      continue
    }
    context.seenSourceKeys.add(prepared.prepared.sourceKey)
    position.set(toStore.length, index)
    toStore.push(prepared.prepared)
  }

  if (toStore.length > 0) {
    const bulkRows = toStore.map((prepared) => toBulkRow(context, prepared))
    const target = {
      workspaceId: context.workspaceId,
      destination: context.destination,
      rows: bulkRows,
    }
    const preview = { ...target, orderEventDedup: context.orderEventDedup }
    const fence = { importId: context.importId, claimToken: context.claimToken }
    // One read tells what is new. A batch of pure replays (a restarted run) needs
    // neither the queue's room nor a write.
    const found = await previewEventRows(preview)
    const hasNew = found.some((outcome) => outcome.status === "created")
    if (
      hasNew &&
      !context.settings.dryRun &&
      !(await sendQueueHasRoom(context.backpressure))
    ) {
      throw new ConversionImportCongestedError()
    }
    let stored = found
    if (!context.settings.dryRun) {
      if (hasNew) {
        stored = await storeEventRows({ ...target, fence })
      } else {
        // Pure replays write nothing. Rows an earlier run committed but crashed
        // before queueing are still `pending`: queue them now (the job ids are
        // deterministic, so a row already queued is never queued twice).
        await enqueueWaiting(context.workspaceId, found)
      }
    }
    for (const [storeIndex, prepared] of toStore.entries()) {
      const outcome = stored[storeIndex]
      const index = position.get(storeIndex)
      if (outcome && index !== undefined) {
        outcomes[index] = outcomeOf(context, prepared, outcome)
      }
    }
  }
  return outcomes
}
