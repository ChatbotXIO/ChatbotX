import type { MetaCapiEventModel } from "@chatbotx.io/database/types"
import {
  MetaConversionsException,
  sendConversionEvent,
} from "@chatbotx.io/integration-meta-conversions"
import { SdkException } from "@chatbotx.io/sdk"
import { mapWithConcurrency } from "@chatbotx.io/utils"
import type {
  MetaCapiActionSource,
  PurchaseContentItem,
} from "@chatbotx.io/utils/meta-capi"
import {
  META_CAPI_MAX_AMOUNT,
  metaCapiValueSchema,
} from "@chatbotx.io/utils/meta-capi"
import { ZodError } from "zod"
import { sumLineAmounts } from "../conversions/decimal"
import { metaCapiEventPublicId } from "../conversions/history-row"
import type { AlreadySentResult } from "../conversions/order-occurrence"
import { workspaceService } from "../workspace/service"
import type { ContactAccessGuard } from "./accessible-contact"
import {
  type BulkEventRow,
  type BulkRowOutcome,
  previewEventRows,
  storeEventRows,
} from "./bulk-store"
import { capiDatasetProvisioner } from "./dataset-provisioner"
import { createStoreCurrencyReader } from "./default-currency"
import { buildEventPayload, findEventIntegration } from "./delivery"
import {
  listMetaDestinations,
  type MetaDestination,
  selectConnectedDestination,
} from "./destination"
import {
  type MetaConversionsErrorBody,
  MetaConversionsRequestError,
  metaConversionsErrorBody,
} from "./errors"
import { resolveEventKind } from "./event-kind"
import { resolveMetaEventName } from "./event-names"
import { resolveMoney } from "./money-fields"
import {
  type CustomerResolution,
  type ResolvedCustomer,
  resolveCustomers,
} from "./offline-customer"
import {
  type OfflineEventInput,
  type SendOfflineEventsInput,
  sendOfflineEventsInput,
} from "./offline-event-schema"
import {
  loadOrderFieldsByNumber,
  type OrderEventFields,
  occurrenceTimeOf,
} from "./order-fields"
import { type ReadinessResult, readinessStrategies } from "./readiness"
import {
  computeCallerRequestHashes,
  deriveEventId,
  type RequestHashes,
} from "./request-hash"
import {
  metaConversionsService,
  resolveCapiAccessTokenForChannel,
} from "./service"
import { externalEventSourceKey } from "./source-key"
import {
  type CapiTestSendLogFields,
  withCapiTestSendLog,
} from "./test-send-log"

/** Each test event is its own request to Meta, so a test call is kept small and its requests few at a time. */
export const MAX_TEST_EVENTS_PER_CALL = 10
const TEST_SEND_CONCURRENCY = 4

/** The outcome of one event of a batch. */
export type OfflineEventResult = {
  index: number
  /** The idempotency key used (explicit, derived or generated); null when the event was refused before one existed. */
  eventId: string | null
  status: "created" | "replayed" | "rejected" | "alreadySent"
  /** `oncePerOrder`: this order's event was already sent to the destination (by whom, as which event); nothing was stored. */
  alreadySent?: AlreadySentResult
  /** `mc_<id>` of the stored event; absent for a refused, dry-run or test-code event. */
  id?: string
  /** False when a retry of this call may create another conversion (no `eventId`, no order identifier). */
  deduplicated?: boolean
  matchedAs?: ResolvedCustomer["matchedAs"]
  /** On a replay: the destination whose event this is, when another destination of the same Meta resource stored it (WhatsApp numbers of one WABA share their keys). */
  destinationKey?: string
  /** The event went to Meta's Test Events with the per-request code; nothing was stored. */
  testSent?: true
  error?: MetaConversionsErrorBody
}

export type OfflineEventsResponse = {
  destinationKey: string
  dryRun: boolean
  results: OfflineEventResult[]
  /** Only for `dryRun`: whether this call would go out as sent. */
  readiness?: ReadinessResult
}

type PreparedEvent = {
  eventId: string
  deduplicated: boolean
  eventName: string
  actionSource: MetaCapiActionSource
  customer: ResolvedCustomer
  occurredAt: Date
  value: string | null
  currency: string | null
  orderId: string | null
  storeOrderId: string | null
  contentIds: string[] | null
  hashes: RequestHashes
  contents: PurchaseContentItem[] | null
}

type PrepareResult =
  | { ok: true; prepared: PreparedEvent }
  | { ok: false; eventId: string | null; error: MetaConversionsErrorBody }

type PrepareContext = {
  destination: MetaDestination
  now: Date
  targetCountry: string | null
  /** The orders the batch names, read once. */
  orders: ReadonlyMap<number, OrderEventFields>
  storeCurrency: () => Promise<string>
}

const refuse = (
  event: OfflineEventInput,
  key: Parameters<typeof metaConversionsErrorBody>[0],
  message?: string,
): PrepareResult => ({
  ok: false,
  eventId: event.eventId ?? null,
  error: metaConversionsErrorBody(key, message),
})

type MoneyFields = {
  /** `Order.id` of the order the event reports; null for an event with its own amounts. */
  storeOrderId: string | null
  value: string | null
  currency: string | null
  orderId: string | null
  contentIds: string[] | null
  contents: PurchaseContentItem[] | null
}

/** Value, currency, order id and product ids of the event: from the order, or as the caller gave them. */
async function resolveMoneyFields(
  context: PrepareContext,
  event: OfflineEventInput,
): Promise<
  | { ok: true; fields: MoneyFields }
  | { ok: false; error: MetaConversionsErrorBody }
> {
  if (event.orderNumber !== undefined) {
    if (event.value || event.currency || event.products) {
      return {
        ok: false,
        error: metaConversionsErrorBody("orderFieldsConflict"),
      }
    }
    const order = context.orders.get(event.orderNumber)
    return order
      ? {
          ok: true,
          fields: {
            storeOrderId: order.id,
            value: order.value,
            currency: order.currency,
            orderId: event.externalOrderId ?? order.orderId,
            contentIds: order.contentIds,
            contents: order.contents,
          },
        }
      : { ok: false, error: metaConversionsErrorBody("orderNotFound") }
  }

  const { products } = event
  // `sumLineAmounts` works on exact integers and throws for a price beyond what
  // a number holds exactly: refuse that event alone, never the batch.
  if (products?.some((product) => product.price > META_CAPI_MAX_AMOUNT)) {
    return { ok: false, error: metaConversionsErrorBody("valueInvalid") }
  }
  const summed = products ? sumLineAmounts(products) : null
  // The same amount rule a typed `value` goes through.
  if (summed !== null && !metaCapiValueSchema.safeParse(summed).success) {
    return { ok: false, error: metaConversionsErrorBody("valueInvalid") }
  }
  const value = event.value ?? summed
  const currency =
    event.currency ?? (value === null ? null : await context.storeCurrency())
  return {
    ok: true,
    fields: {
      storeOrderId: null,
      value,
      currency,
      orderId: event.externalOrderId ?? null,
      contentIds: products
        ? products.flatMap((product) => product.productId ?? product.name ?? [])
        : null,
      contents: products
        ? products.map((product) => ({
            id: product.productId ?? product.name ?? "",
            quantity: product.quantity,
            itemPrice: product.price,
          }))
        : null,
    },
  }
}

/** The stable order identifier an event's key is derived from, kind-prefixed so the two never collide. */
const orderIdentifierOf = (event: OfflineEventInput): string | undefined => {
  if (event.orderNumber !== undefined) {
    return `order:${event.orderNumber}`
  }
  return event.externalOrderId ? `external:${event.externalOrderId}` : undefined
}

/**
 * Validates one event and turns it into what would be stored: no write, no
 * reservation, no call to Meta. Every refusal is a per-event result, so one bad
 * event never fails its neighbours. The customer and the orders are resolved for
 * the whole batch beforehand.
 */
async function prepareEvent(
  context: PrepareContext,
  event: OfflineEventInput,
  resolved: CustomerResolution,
): Promise<PrepareResult> {
  if (!resolved.ok) {
    return { ok: false, eventId: event.eventId ?? null, error: resolved.error }
  }
  // An event that names an order of this workspace and sends no time happened when that
  // occurrence did (the order placed, paid, shipped...), so repeating the call never makes
  // the same sale new again. An explicit `eventId` or an external order id alone has no such
  // anchor: the time defaults to now, and the idempotency key is kept 92 days
  // (see `idempotencyKeyRetentionMs`).
  const namedOrder =
    event.orderNumber === undefined
      ? undefined
      : context.orders.get(event.orderNumber)
  const orderTime = namedOrder && occurrenceTimeOf(namedOrder, event.event)
  const occurredAt = event.occurredAt ?? orderTime ?? context.now
  const kind = resolveEventKind({
    customer: resolved.customer,
    resolveName: (actionSource) =>
      resolveMetaEventName({
        event: event.event,
        customName: event.customName,
        actionSource,
      }),
    occurredAt,
    now: context.now,
  })
  if (!kind.ok) {
    return { ok: false, eventId: event.eventId ?? null, error: kind.error }
  }
  const { customer, actionSource, eventName } = kind

  const money = await resolveMoneyFields(context, event)
  if (!money.ok) {
    return { ok: false, eventId: event.eventId ?? null, error: money.error }
  }
  const { orderId, storeOrderId, contentIds, contents } = money.fields
  const amount = await resolveMoney({
    value: money.fields.value,
    currency: money.fields.currency,
    storeCurrency: context.storeCurrency,
    eventName,
  })
  if (!amount.ok) {
    return { ok: false, eventId: event.eventId ?? null, error: amount.error }
  }
  const { value, currency } = amount

  const { eventId, deduplicated } = await deriveEventId({
    explicitEventId: event.eventId,
    resourceId: context.destination.metaResourceId,
    orderIdentifier: orderIdentifierOf(event),
    // The event as the caller named it, never the name it went out under: a
    // chat event that falls back to an in-store sale keeps its key.
    eventKey: `${event.event}:${event.customName ?? ""}`,
  })
  const hashes = await computeCallerRequestHashes({
    channel: context.destination.channel,
    resourceId: context.destination.metaResourceId,
    event: event.event,
    customName: event.customName ?? null,
    explicitOccurredAt: event.occurredAt ?? null,
    value: event.value ?? null,
    currency: event.currency ?? null,
    orderNumber: event.orderNumber ?? null,
    externalOrderId: event.externalOrderId ?? null,
    products: event.products ?? null,
    contact: event.customer.contact ?? null,
    userData: resolved.callerUserData,
  })

  return {
    ok: true,
    prepared: {
      eventId,
      deduplicated,
      eventName,
      actionSource,
      customer,
      occurredAt,
      value,
      currency,
      orderId,
      storeOrderId,
      contentIds,
      contents,
      hashes,
    },
  }
}

/** A replay whose stored event belongs to another integration of the same Meta resource. */
type ForeignReplay = { index: number; integrationId: string }

/** Says, on each such replay, which destination stored the event (one lookup, only when there is one). */
async function nameForeignReplays(
  workspaceId: string,
  results: OfflineEventResult[],
  replays: readonly ForeignReplay[],
): Promise<void> {
  if (replays.length === 0) {
    return
  }
  const destinations = await listMetaDestinations(workspaceId)
  for (const { index, integrationId } of replays) {
    const storedBy = destinations.find(
      (candidate) => candidate.integrationId === integrationId,
    )
    const result = results[index]
    if (storedBy && result) {
      results[index] = { ...result, destinationKey: storedBy.destinationKey }
    }
  }
}

/** A prepared event with its position in the batch. */
type BatchItem = { index: number; prepared: PreparedEvent }

const sourceKeyOf = (destination: MetaDestination, item: BatchItem): string =>
  externalEventSourceKey(destination.metaResourceId, item.prepared.eventId)

const baseResult = (item: BatchItem) => ({
  index: item.index,
  eventId: item.prepared.eventId,
  deduplicated: item.prepared.deduplicated,
  matchedAs: item.prepared.customer.matchedAs,
})

const matchedAsOf = (
  row: Pick<MetaCapiEventModel, "contactInboxId">,
): ResolvedCustomer["matchedAs"] => (row.contactInboxId ? "chat" : "inStore")

function toResult(
  item: BatchItem,
  outcome: BulkRowOutcome,
): OfflineEventResult {
  const base = baseResult(item)
  // A replay reports how the event was actually sent, whatever this call
  // would resolve to now. One whose working row was pruned has only its id.
  const replayedRow = outcome.status === "replayed" ? outcome.row : null
  const storedKind = replayedRow ? matchedAsOf(replayedRow) : undefined
  let storedId: string | null | undefined
  if (outcome.status === "created") {
    storedId = outcome.row?.id
  } else if (outcome.status === "replayed") {
    storedId = outcome.row?.id ?? outcome.originId
  }
  switch (outcome.status) {
    case "created":
    case "replayed":
      return {
        ...base,
        ...(storedKind && { matchedAs: storedKind }),
        status: outcome.status,
        ...(storedId && { id: metaCapiEventPublicId(storedId) }),
      }
    case "conflict":
      return {
        ...base,
        status: "rejected",
        error: metaConversionsErrorBody("idempotencyConflict"),
      }
    case "alreadySent":
      return {
        ...base,
        status: "alreadySent",
        alreadySent: outcome.alreadySent,
      }
    case "disconnected":
      return {
        ...base,
        status: "rejected",
        error: metaConversionsErrorBody("destinationNotConnected"),
      }
    default:
      return outcome satisfies never
  }
}

const toBulkRow = (input: {
  workspaceId: string
  destination: MetaDestination
  createdById?: string
  item: BatchItem
}): BulkEventRow => {
  const { prepared } = input.item
  const { customer } = prepared
  const sourceKey = sourceKeyOf(input.destination, input.item)
  return {
    sourceKey,
    hashes: prepared.hashes,
    // A key the caller can replay is kept after the working row is pruned; a
    // generated one dedups nothing.
    reserveKey: prepared.deduplicated,
    toValues: (datasetId) => ({
      workspaceId: input.workspaceId,
      channel: input.destination.channel,
      integrationId: input.destination.integrationId,
      contactInboxId:
        customer.matchedAs === "chat" ? customer.contactInboxId : null,
      // An in-store sale for an existing contact keeps the link to it; a chat
      // customer's contact is the contact inbox's.
      contactId: customer.matchedAs === "inStore" ? customer.contactId : null,
      storeOrderId: prepared.storeOrderId,
      eventName: prepared.eventName,
      actionSource: prepared.actionSource,
      contentType: prepared.contentIds ? "product" : null,
      contentIds: prepared.contentIds,
      currency: prepared.currency,
      orderId: prepared.orderId,
      value: prepared.value,
      // A chat-matched event is a signal about a contact, like the Inbox and the
      // contact route send; an in-store one has no contact: `offline`.
      source: customer.matchedAs === "chat" ? "manual" : "offline",
      sourceKey,
      occurredAt: prepared.occurredAt,
      capiStatus: "pending",
      userData: customer.userData,
      createdById: input.createdById ?? null,
      datasetId,
      contents: prepared.contents,
      requestHash: prepared.hashes.current,
    }),
  }
}

/** What a Test Events post carries of a prepared event (the order lines and the stored identity are not needed). */
export type TestPostable = Pick<
  PreparedEvent,
  | "eventId"
  | "eventName"
  | "actionSource"
  | "customer"
  | "occurredAt"
  | "value"
  | "currency"
  | "orderId"
  | "contentIds"
  | "contents"
>

type TestPoster = (event: TestPostable) => Promise<void>

/** A failure the platform's API reported (Meta Conversions or another SDK client), as opposed to a bug. */
export const isProviderException = (
  error: unknown,
): error is MetaConversionsException | SdkException =>
  error instanceof MetaConversionsException || error instanceof SdkException

/**
 * Prepares the poster of Test Events: the integration, token and dataset are
 * read ONCE; each event is then one request to Meta, sent with the per-request
 * code. Nothing is stored and nothing is reserved: the code is used for this
 * call only. Meta's own refusal is thrown as the platform's exception.
 */
export async function createTestPoster(input: {
  workspaceId: string
  destination: MetaDestination
  testEventCode: string
  capiLimitedDataUse: boolean
}): Promise<TestPoster> {
  const { destination } = input
  const integration = await findEventIntegration(destination.channel, {
    integrationId: destination.integrationId,
    workspaceId: input.workspaceId,
  })
  // A destination that is gone never falls through to the stored path: a test
  // call stores nothing.
  if (!integration) {
    throw new MetaConversionsRequestError("destinationNotConnected")
  }
  const auth = await resolveCapiAccessTokenForChannel(
    destination.channel,
    integration,
  ).catch((error: unknown) => {
    // An unreadable stored credential is a destination that is not connected.
    if (error instanceof ZodError) {
      throw new MetaConversionsRequestError("destinationNotConnected")
    }
    throw error
  })
  const datasetId = await metaConversionsService
    .ensureDatasetId({
      channel: destination.channel,
      integration,
      provisionDataset: capiDatasetProvisioner(destination.channel),
    })
    .catch((error: unknown) => {
      if (isProviderException(error)) {
        throw new MetaConversionsRequestError("testEventFailed", error.message)
      }
      throw error
    })
  return async (event) => {
    const { customer } = event
    const eventId = `test:${event.eventId}`
    const logFields: CapiTestSendLogFields = {
      workspaceId: input.workspaceId,
      integrationId: destination.integrationId,
      channel: destination.channel,
      datasetId,
      eventId,
      eventName: event.eventName,
      value: event.value ?? undefined,
      currency: event.currency ?? undefined,
    }
    await withCapiTestSendLog(logFields, () =>
      sendConversionEvent({
        testEventCode: input.testEventCode,
        ...buildEventPayload({
          channel: destination.channel,
          accessToken: auth.accessToken,
          datasetId,
          eventName: event.eventName,
          actionSource: event.actionSource,
          occurredAt: event.occurredAt,
          eventId,
          contactInboxSourceId:
            customer.matchedAs === "chat"
              ? customer.messagingSourceId
              : undefined,
          ctwaClid:
            customer.matchedAs === "chat" ? customer.ctwaClid : undefined,
          value: event.value,
          currency: event.currency,
          orderId: event.orderId,
          contentType: event.contentIds ? "product" : null,
          contentIds: event.contentIds,
          contents: event.contents,
          userData: customer.userData ?? {},
          limitedDataUse: input.capiLimitedDataUse,
          integration,
        }),
      }),
    )
  }
}

type TestSender = (item: BatchItem) => Promise<OfflineEventResult>

/** The batch's sender: each event's post, with the platform's refusal as that event's result. */
async function createTestSender(
  input: Parameters<typeof createTestPoster>[0],
): Promise<TestSender> {
  const post = await createTestPoster(input)
  return async (item) => {
    try {
      await post({ ...item.prepared })
    } catch (error) {
      if (isProviderException(error)) {
        return {
          ...baseResult(item),
          status: "rejected",
          error: metaConversionsErrorBody("testEventFailed", error.message),
        }
      }
      throw error
    }
    return { ...baseResult(item), status: "created", testSent: true }
  }
}

/**
 * Sends a batch of in-store / offline events (at most 100), one result each,
 * with a constant number of queries and one queue round trip whatever the size:
 * the destination, workspace and store currency are read once, the contacts, their
 * chats and the orders each with one query, and the stored events are written in
 * one transaction.
 *
 * - `eventId` is the idempotency key. The stored row's `sourceKey` is
 *   `ext:{metaResourceId}:{eventId}` (shared with the file import, scoped by the
 *   Page / Instagram account / WABA so a reconnected channel keeps its keys), so the
 *   same id on two destinations is two events. The same id with the same content is `replayed`; with other
 *   content it is a per-event `idempotencyConflict` (compared by the versioned
 *   request hash). Without `eventId` an order identifier derives one; without
 *   either a new id is generated and `deduplicated` is false.
 * - Every event is validated first: a stale or invalid event never fails a valid
 *   neighbour.
 * - `dryRun` validates everything and reports what would be created, replayed or
 *   refused; it stores and sends nothing and reserves no id.
 * - `testEventCode` sends each valid event to Meta, also shown in Test events.
 *   Meta may use it for ad measurement. Stores no event and never keeps the code.
 */
export async function sendOfflineEvents(
  rawInput: SendOfflineEventsInput,
  options: {
    assertContactAccess?: ContactAccessGuard
    canMatchByEmailOrPhone?: boolean
  } = {},
): Promise<OfflineEventsResponse> {
  const input = sendOfflineEventsInput.parse(rawInput)
  if (input.testEventCode && input.events.length > MAX_TEST_EVENTS_PER_CALL) {
    throw new MetaConversionsRequestError(
      "testBatchTooLarge",
      `A test send takes at most ${MAX_TEST_EVENTS_PER_CALL} events: each one is a request to Meta.`,
    )
  }
  const destination = await selectConnectedDestination({
    workspaceId: input.workspaceId,
    destinationKey: input.destinationKey,
  })
  const workspace = await workspaceService.findById({ id: input.workspaceId })

  const [customers, orders] = await Promise.all([
    resolveCustomers({
      workspaceId: input.workspaceId,
      targetCountry: workspace.targetCountry,
      destination,
      customers: input.events.map((event) => event.customer),
      assertContactAccess: options.assertContactAccess,
      canMatchByEmailOrPhone: options.canMatchByEmailOrPhone,
    }),
    loadOrderFieldsByNumber({
      workspaceId: input.workspaceId,
      orderNumbers: input.events.flatMap((event) =>
        event.orderNumber === undefined ? [] : [event.orderNumber],
      ),
    }),
  ])
  const context: PrepareContext = {
    destination,
    now: new Date(),
    targetCountry: workspace.targetCountry,
    orders,
    storeCurrency: createStoreCurrencyReader(input.workspaceId),
  }

  const results: OfflineEventResult[] = []
  const foreignReplays: ForeignReplay[] = []
  const items: BatchItem[] = []
  for (const [index, event] of input.events.entries()) {
    const resolved = customers[index]
    const prepared = resolved
      ? await prepareEvent(context, event, resolved)
      : refuse(event, "customerRequired")
    if (prepared.ok) {
      items.push({ index, prepared: prepared.prepared })
    } else {
      results[index] = {
        index,
        eventId: prepared.eventId,
        status: "rejected",
        error: prepared.error,
      }
    }
  }

  if (items.length > 0) {
    if (!input.dryRun && input.testEventCode) {
      const sendTest = await createTestSender({
        workspaceId: input.workspaceId,
        destination,
        testEventCode: input.testEventCode,
        capiLimitedDataUse: workspace.capiLimitedDataUse,
      })
      const settled = await mapWithConcurrency(
        items,
        TEST_SEND_CONCURRENCY,
        async (item) => {
          results[item.index] = await sendTest(item)
        },
      )
      // A provider refusal is that event's result; anything else is a failure of the call.
      for (const outcome of settled) {
        if (outcome.status === "rejected") {
          throw outcome.reason
        }
      }
    } else {
      const rows = items.map((item) =>
        toBulkRow({
          workspaceId: input.workspaceId,
          destination,
          createdById: input.createdById,
          item,
        }),
      )
      const outcomes = await (input.dryRun
        ? previewEventRows({
            workspaceId: input.workspaceId,
            destination,
            rows,
            orderEventDedup: workspace.orderEventDedup,
          })
        : storeEventRows({ workspaceId: input.workspaceId, destination, rows }))
      for (const [position, item] of items.entries()) {
        const outcome = outcomes[position]
        if (outcome) {
          results[item.index] = toResult(item, outcome)
          if (
            outcome.status === "replayed" &&
            outcome.row &&
            outcome.row.integrationId !== destination.integrationId
          ) {
            foreignReplays.push({
              index: item.index,
              integrationId: outcome.row.integrationId,
            })
          }
        }
      }
    }
  }

  await nameForeignReplays(input.workspaceId, results, foreignReplays)

  return {
    destinationKey: destination.destinationKey,
    dryRun: Boolean(input.dryRun),
    results,
    ...(input.dryRun && {
      readiness: readinessStrategies.offline({
        rejections: results.flatMap((result) =>
          result.error ? [{ index: result.index, error: result.error }] : [],
        ),
      }),
    }),
  }
}
