import type { DatabaseClient } from "@chatbotx.io/database/client"
import type { OrderStatus } from "@chatbotx.io/database/partials"
import {
  adsConversionRuleRepository,
  orderRepository,
} from "@chatbotx.io/database/repositories"
import type { AdsConversionOrderStatus } from "@chatbotx.io/database/schema"
import type {
  AdsConversionEventModel,
  AdsConversionRuleModel,
  OrderModel,
} from "@chatbotx.io/database/types"
import {
  metaCapiCurrencySchema,
  metaCapiValueSchema,
} from "@chatbotx.io/utils/meta-capi"
import { logger } from "../logger"
import { orderContents } from "../meta-conversions/order-fields"
import { adsConversionEventTypeConfig } from "./event-type-config"
import {
  type RuleEventTarget,
  resolveRuleEventTargets,
  ruleEventValues,
} from "./rule-event-targets"
import { orderRuleSourceEventId } from "./rule-source-event-id"
import { adsConversionRuleAnyTriggerSchema } from "./schema"
import { insertPendingConversionEvent } from "./shared"

type OrderDetail = NonNullable<
  Awaited<ReturnType<typeof orderRepository.findDetail>>
>

export type RecordOrderOccurrencesInput = {
  /** The order as of the event. */
  order: OrderModel
  /** The order events this transaction made happen (a status event, `orderPaid`, `orderRefunded`, `orderUnpaid`). */
  events: AdsConversionOrderStatus[]
}

/**
 * The status an order's history row records for the events that are an order
 * status. A repeated move (shipped, rolled back, shipped) writes a second row
 * with the same `toStatus`, which is how the first occurrence is told apart
 * without a ledger. The creation and payment events are one-way and fire once.
 */
const historyStatusByOrderStatus: Partial<
  Record<AdsConversionOrderStatus, OrderStatus>
> = {
  orderAccepted: "accepted",
  orderShipped: "shipped",
  orderConcluded: "concluded",
  orderCancelled: "cancelled",
}

/**
 * The dedup identity of an occurrence. Only the creation pair shares a key, so
 * an order that is both new and unpaid (cash on delivery) sends once; every
 * other status keeps its own.
 */
const occurrenceKeyByOrderStatus: Partial<
  Record<AdsConversionOrderStatus, string>
> = {
  newOrder: "created",
  orderUnpaid: "created",
}

const occurrenceKeyOf = (status: AdsConversionOrderStatus): string =>
  occurrenceKeyByOrderStatus[status] ?? status

/** An order that is placed unpaid is also the `orderUnpaid` occurrence. */
const statusesFired = (
  event: AdsConversionOrderStatus,
  order: OrderModel,
): AdsConversionOrderStatus[] =>
  event === "newOrder" && order.paymentStatus === "unpaid"
    ? ["newOrder", "orderUnpaid"]
    : [event]

const isFirstOccurrence = (
  status: AdsConversionOrderStatus,
  detail: OrderDetail,
): boolean => {
  const historyStatus = historyStatusByOrderStatus[status]
  return (
    historyStatus === undefined ||
    detail.history.filter((row) => row.toStatus === historyStatus).length === 1
  )
}

/** The statuses a rule listens to on `order`: none when the rule is narrowed to other order sources. */
const listedStatuses = (
  rule: AdsConversionRuleModel,
  order: OrderModel,
): readonly AdsConversionOrderStatus[] => {
  const trigger = adsConversionRuleAnyTriggerSchema.safeParse(rule.trigger)
  if (!trigger.success || trigger.data.type !== "orderStatus") {
    return []
  }
  const { sources, statuses } = trigger.data
  return !sources?.length || sources.includes(order.source) ? statuses : []
}

/** What an order rule snapshots onto its event. */
type OrderEventSnapshot = Pick<
  AdsConversionEventModel,
  "value" | "currency" | "orderId" | "storeOrderId" | "contents"
>

/**
 * The value, currency and lines a rule takes from the order, or null when the
 * rule's event needs a value the order cannot provide (a Purchase is never
 * stored without one). `fixed` is rejected on order rules when they are saved,
 * so only `orderTotal` carries a value here.
 */
function snapshotOrder(
  rule: AdsConversionRuleModel,
  order: OrderModel,
  detail: OrderDetail,
): OrderEventSnapshot | null {
  const orderId = String(order.number)
  if (rule.valueSource === "orderTotal") {
    const value = metaCapiValueSchema.safeParse(String(order.total))
    const currency = metaCapiCurrencySchema.safeParse(order.currency)
    return value.success && currency.success
      ? {
          value: value.data,
          currency: currency.data,
          orderId,
          storeOrderId: order.id,
          contents: orderContents(detail).contents,
        }
      : null
  }
  return adsConversionEventTypeConfig[rule.eventType].requiresValue
    ? null
    : {
        value: null,
        currency: null,
        orderId,
        storeOrderId: order.id,
        contents: null,
      }
}

type StoredOrderEvent = {
  target: RuleEventTarget
  rule: AdsConversionRuleModel
  sourceEventId: string
  snapshot: OrderEventSnapshot
}

/**
 * Stores one pending row inside the order's transaction. Nothing is enqueued here:
 * the caller enqueues once the transaction commits, and the pending redrive delivers
 * a row whose enqueue never happened.
 */
async function storeOrderEvent(
  input: { order: OrderModel; occurredAt: Date } & StoredOrderEvent,
  tx: DatabaseClient,
): Promise<AdsConversionEventModel | null> {
  const { order, occurredAt, target, rule, sourceEventId, snapshot } = input
  const stored = await insertPendingConversionEvent(
    ruleEventValues(order.workspaceId, target, {
      eventType: rule.eventType,
      sourceEventId,
      occurredAt,
      ...snapshot,
    }),
    tx,
  )
  if (stored?.alreadySent) {
    logger.info(
      { orderId: order.id, ruleId: rule.id, ...stored.alreadySent },
      "ads conversion: the order's event was already sent to this destination; rule event skipped",
    )
  }
  return stored?.inserted ?? null
}

/**
 * Auto send for the `orderStatus` trigger, run INSIDE the transaction that made the
 * order event happen (placing, a status move, a payment, a live store sync), so the
 * occurrence is stored with it or not at all: a crash or a failed enqueue after the
 * commit loses nothing, the pending redrive delivers the rows. A pending conversion is
 * stored for every enabled order rule listening to an event, for each chat of the order's
 * contact that the rule's destination serves: an `adAttributed` rule reaches every chat an
 * ad reached, an `everyone` rule only the order's own chat when it has one (one order,
 * one conversation, one event per rule). Only for orders with a
 * contact, exactly like the order's own triggers and webhooks (the callers already skip
 * history syncs and never-paid cancels).
 *
 * The first-occurrence check reads the order's history in this same transaction, after
 * the history row it is about was written and under the order's row lock, so two moves
 * to the same status are counted one after the other and exactly one is the first.
 *
 * Cost: an order of a workspace with no order rule pays one indexed rule query. A
 * failure here fails the transaction, by design: that is the durability being bought.
 * The rows are returned so the caller can enqueue them after the commit.
 */
export async function recordOrderOccurrences(
  tx: DatabaseClient,
  input: RecordOrderOccurrencesInput,
): Promise<AdsConversionEventModel[]> {
  const { order, events } = input
  if (!order.contactId || events.length === 0) {
    return []
  }

  const rules = await adsConversionRuleRepository.listEnabledByTriggerType(
    { workspaceId: order.workspaceId, triggerType: "orderStatus" },
    tx,
  )
  const fired = [
    ...new Set(events.flatMap((event) => statusesFired(event, order))),
  ]

  // One event per rule per occurrence: a rule listening to both creation
  // states collapses to the one `created` key.
  const listening = new Map<
    AdsConversionRuleModel,
    AdsConversionOrderStatus[]
  >()
  for (const rule of rules) {
    const listened = listedStatuses(rule, order)
    const statuses = fired.filter((status) => listened.includes(status))
    if (statuses.length > 0) {
      listening.set(rule, statuses)
    }
  }
  if (listening.size === 0) {
    return []
  }

  const detail = await orderRepository.findDetail(
    { workspaceId: order.workspaceId, orderId: order.id },
    tx,
  )
  if (!detail) {
    throw new Error(`Order ${order.id} vanished inside its own transaction`)
  }
  const keysByRule = new Map<AdsConversionRuleModel, string[]>()
  for (const [rule, statuses] of listening) {
    const keys = [
      ...new Set(
        statuses
          .filter((status) => isFirstOccurrence(status, detail))
          .map(occurrenceKeyOf),
      ),
    ]
    if (keys.length > 0) {
      keysByRule.set(rule, keys)
    }
  }
  if (keysByRule.size === 0) {
    return []
  }

  const matched = [...keysByRule.keys()]
  const targets = await resolveRuleEventTargets(
    {
      workspaceId: order.workspaceId,
      contactId: order.contactId,
      rules: matched,
      everyoneContactInboxId: order.contactInboxId ?? undefined,
    },
    tx,
  )

  if (targets.length === 0) {
    logger.info(
      {
        orderId: order.id,
        workspaceId: order.workspaceId,
        events: fired,
        ruleIds: matched.map((rule) => rule.id),
      },
      "ads conversion: order rules listen, but the contact has no chat they can send for on their destination; nothing stored",
    )
  }

  const occurredAt = new Date()
  const stored: AdsConversionEventModel[] = []
  for (const target of targets) {
    for (const rule of target.rules) {
      const snapshot = snapshotOrder(rule, order, detail)
      if (!snapshot) {
        logger.warn(
          { orderId: order.id, ruleId: rule.id },
          "ads conversion: an order rule has no value to send; skipped",
        )
        continue
      }
      for (const key of keysByRule.get(rule) ?? []) {
        const storedEvent = await storeOrderEvent(
          {
            order,
            occurredAt,
            target,
            rule,
            snapshot,
            sourceEventId: orderRuleSourceEventId({
              ruleId: rule.id,
              orderId: order.id,
              occurrence: key,
              eventType: rule.eventType,
            }),
          },
          tx,
        )
        if (storedEvent) {
          logger.info(
            {
              orderId: order.id,
              workspaceId: order.workspaceId,
              ruleId: rule.id,
              eventType: rule.eventType,
              occurrence: key,
              adsConversionEventId: storedEvent.id,
            },
            "ads conversion: order event stored; the worker sends it to Meta",
          )
          stored.push(storedEvent)
        }
      }
    }
  }
  return stored
}
