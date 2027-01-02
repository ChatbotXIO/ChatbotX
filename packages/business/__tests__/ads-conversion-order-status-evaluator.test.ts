import type { AdsConversionOrderStatus } from "@chatbotx.io/database/schema"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { defaultEventTypeByOrderStatus } from "../src/ads-conversion/event-type-config"

const mocks = vi.hoisted(() => ({
  listEnabledByTriggerType: vi.fn(),
  listAdEligibleInboxesByContacts: vi.fn(),
  findAttributionsByContactInboxes: vi.fn(),
  findAttributionsByAdReferral: vi.fn(),
  insertPendingConversionEvent: vi.fn(),
  findDetail: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  adsConversionRuleRepository: {
    listEnabledByTriggerType: mocks.listEnabledByTriggerType,
  },
  contactInboxRepository: {
    listAdEligibleInboxesByContacts: mocks.listAdEligibleInboxesByContacts,
  },
  adsConversionEventRepository: {
    findAttributionsByContactInboxes: mocks.findAttributionsByContactInboxes,
    findAttributionsByAdReferral: mocks.findAttributionsByAdReferral,
  },
  orderRepository: { findDetail: mocks.findDetail },
}))
vi.mock("../src/ads-conversion/shared", () => ({
  insertPendingConversionEvent: mocks.insertPendingConversionEvent,
}))
vi.mock("../src/logger", () => ({
  logger: { warn: mocks.warn, error: mocks.error, info: mocks.info },
}))

const { recordOrderOccurrences } = await import(
  "../src/ads-conversion/order-status-evaluator"
)

const TX = { tx: true } as never

/** One order event recorded in a transaction, reading the order detail the way the order service's transaction does. */
const evaluateOrderStatusRules = (input: {
  order: never
  event: AdsConversionOrderStatus
  loadDetail: () => Promise<unknown>
}) => {
  mocks.findDetail.mockImplementation(input.loadDetail)
  return recordOrderOccurrences(TX, {
    order: input.order,
    events: [input.event],
  })
}

const MESSENGER_INBOX = {
  contactId: "9",
  contactInboxId: "ci-m",
  integrationId: "201",
  channel: "messenger" as const,
}
const WHATSAPP_INBOX = {
  contactId: "9",
  contactInboxId: "ci-w",
  integrationId: "100",
  channel: "whatsapp" as const,
}

type RuleOverrides = {
  id?: string
  statuses: AdsConversionOrderStatus[]
  eventType?: string
  channel?: "messenger" | "whatsapp"
  valueSource?: "none" | "orderTotal" | "fixed"
  currency?: string | null
  audience?: "adAttributed" | "everyone"
  sources?: string[]
}

const rule = ({
  id = "r1",
  statuses,
  eventType = "orderCreated",
  channel = "messenger",
  valueSource = "none",
  currency = null,
  audience = "adAttributed",
  sources,
}: RuleOverrides) =>
  ({
    id,
    workspaceId: "1",
    channel,
    integrationMessengerId: channel === "messenger" ? "201" : null,
    integrationWhatsappId: channel === "whatsapp" ? "100" : null,
    integrationInstagramId: null,
    integrationFacebookAdsId: null,
    eventType,
    trigger: { type: "orderStatus", statuses, ...(sources && { sources }) },
    enabled: true,
    valueSource,
    value: null,
    currency,
    audience,
  }) as never

const order = (overrides: Record<string, unknown> = {}) =>
  ({
    id: "500",
    workspaceId: "1",
    contactId: "9",
    number: 42,
    total: 120.5,
    currency: "usd",
    paymentStatus: "paid",
    source: "manual",
    ...overrides,
  }) as never

const loadedDetails = vi.hoisted(() => vi.fn())
const detail = (toStatuses: string[] = []) => {
  const loaded = {
    items: [{ productId: "p1", name: "Shirt", quantity: 2, unitPrice: 60.25 }],
    history: toStatuses.map((toStatus) => ({ toStatus })),
  }
  return (() => {
    loadedDetails()
    return Promise.resolve(loaded)
  }) as never
}

const insertedValues = () =>
  mocks.insertPendingConversionEvent.mock.calls.map(([values]) => values)

beforeEach(() => {
  vi.resetAllMocks()
  mocks.listEnabledByTriggerType.mockResolvedValue([])
  mocks.listAdEligibleInboxesByContacts.mockResolvedValue([MESSENGER_INBOX])
  mocks.findAttributionsByAdReferral.mockResolvedValue([
    { id: "ci-m", referral: { adId: "ad-1" }, integrationId: "201" },
  ])
  mocks.findAttributionsByContactInboxes.mockResolvedValue([
    {
      id: "ci-w",
      wabaId: "waba-1",
      referral: { ctwaClid: "click-1", adId: "ad-2" },
      integrationId: "100",
    },
  ])
  mocks.insertPendingConversionEvent.mockImplementation(
    (values: { sourceEventId: string }) =>
      Promise.resolve({ inserted: { id: `row-${values.sourceEventId}` } }),
  )
})

const historyByStatus: Partial<Record<AdsConversionOrderStatus, string[]>> = {
  orderAccepted: ["accepted"],
  orderShipped: ["shipped"],
  orderConcluded: ["concluded"],
  orderCancelled: ["cancelled"],
}

describe("order status events", () => {
  test.each(
    Object.entries(defaultEventTypeByOrderStatus).map(
      ([status, eventType]) =>
        [
          status as AdsConversionOrderStatus,
          eventType ?? "orderCreated",
        ] as const,
    ),
  )("%s stores one pending row of its event type", async (status, eventType) => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule({
        statuses: [status],
        eventType,
        ...(eventType === "purchase"
          ? { valueSource: "orderTotal", currency: null }
          : {}),
      }),
    ])

    await evaluateOrderStatusRules({
      order: order({ paymentStatus: "paid" }),
      event: status,
      loadDetail: detail(historyByStatus[status]),
    })

    expect(insertedValues()).toEqual([
      expect.objectContaining({
        workspaceId: "1",
        channel: "messenger",
        integrationMessengerId: "201",
        source: "rule",
        eventType,
        contactInboxId: "ci-m",
        adId: "ad-1",
        capiStatus: "pending",
        orderId: "42",
        // The ChatbotX order itself, apart from the number Meta receives.
        storeOrderId: "500",
      }),
    ])
  })

  test("asks for the enabled order rules of the workspace only", async () => {
    await evaluateOrderStatusRules({
      order: order(),
      event: "orderPaid",
      loadDetail: detail(),
    })

    expect(mocks.listEnabledByTriggerType).toHaveBeenCalledWith(
      { workspaceId: "1", triggerType: "orderStatus" },
      TX,
    )
    expect(mocks.insertPendingConversionEvent).not.toHaveBeenCalled()
  })

  test("a rule that listens to another status stores nothing and looks up no chat", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule({ statuses: ["orderShipped"] }),
    ])

    await evaluateOrderStatusRules({
      order: order(),
      event: "orderPaid",
      loadDetail: detail(),
    })

    expect(mocks.listAdEligibleInboxesByContacts).not.toHaveBeenCalled()
    expect(mocks.insertPendingConversionEvent).not.toHaveBeenCalled()
  })

  test("an order without a contact sends nothing and queries nothing", async () => {
    await evaluateOrderStatusRules({
      order: order({ contactId: null }),
      event: "newOrder",
      loadDetail: detail(),
    })

    expect(mocks.listEnabledByTriggerType).not.toHaveBeenCalled()
    expect(mocks.insertPendingConversionEvent).not.toHaveBeenCalled()
  })
})

describe("detail loading", () => {
  test("a workspace with no order rule never loads the detail", async () => {
    await evaluateOrderStatusRules({
      order: order(),
      event: "orderShipped",
      loadDetail: detail(["shipped"]),
    })

    expect(loadedDetails).not.toHaveBeenCalled()
  })

  test("a rule that listens to another status never loads the detail", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule({ statuses: ["orderShipped"] }),
    ])

    await evaluateOrderStatusRules({
      order: order(),
      event: "orderPaid",
      loadDetail: detail(),
    })

    expect(loadedDetails).not.toHaveBeenCalled()
  })

  test("a rule that listens loads it once, however many rules match", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule({ id: "a", statuses: ["orderPaid"] }),
      rule({ id: "b", statuses: ["orderPaid"] }),
    ])

    await evaluateOrderStatusRules({
      order: order(),
      event: "orderPaid",
      loadDetail: detail(),
    })

    expect(loadedDetails).toHaveBeenCalledOnce()
  })
})

describe("dedup key", () => {
  const sourceEventIds = () =>
    insertedValues().map((values) => values.sourceEventId)

  test("is rule, order, occurrence and event type", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule({ id: "77", statuses: ["orderShipped"], eventType: "orderShipped" }),
    ])

    await evaluateOrderStatusRules({
      order: order(),
      event: "orderShipped",
      loadDetail: detail(["shipped"]),
    })

    expect(sourceEventIds()).toEqual([
      "rule:77:order:500:occurrence:orderShipped:event:orderShipped",
    ])
  })

  test("a cash order that is new and unpaid sends once, even for a rule that listens to both", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule({ statuses: ["newOrder", "orderUnpaid"] }),
    ])

    await evaluateOrderStatusRules({
      order: order({ paymentStatus: "unpaid" }),
      event: "newOrder",
      loadDetail: detail(),
    })

    expect(sourceEventIds()).toEqual([
      "rule:r1:order:500:occurrence:created:event:orderCreated",
    ])
  })

  test("a rule that listens only to orderUnpaid fires when a cash order is placed", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule({ statuses: ["orderUnpaid"] }),
    ])

    await evaluateOrderStatusRules({
      order: order({ paymentStatus: "unpaid" }),
      event: "newOrder",
      loadDetail: detail(),
    })

    expect(sourceEventIds()).toEqual([
      "rule:r1:order:500:occurrence:created:event:orderCreated",
    ])
  })

  test("an online order sends at creation and at payment under one key, then Purchase under its own", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule({ id: "a", statuses: ["orderUnpaid", "newOrder"] }),
      rule({
        id: "b",
        statuses: ["orderPaid"],
        eventType: "purchase",
        valueSource: "orderTotal",
        currency: null,
      }),
    ])

    await evaluateOrderStatusRules({
      order: order({ paymentStatus: "unpaid" }),
      event: "orderUnpaid",
      loadDetail: detail(),
    })
    await evaluateOrderStatusRules({
      order: order({ paymentStatus: "paid" }),
      event: "orderPaid",
      loadDetail: detail(),
    })
    await evaluateOrderStatusRules({
      order: order({ paymentStatus: "paid" }),
      event: "newOrder",
      loadDetail: detail(),
    })

    expect(sourceEventIds()).toEqual([
      "rule:a:order:500:occurrence:created:event:orderCreated",
      "rule:b:order:500:occurrence:orderPaid:event:purchase",
      "rule:a:order:500:occurrence:created:event:orderCreated",
    ])
  })

  test("a concluded cash order with an orderConcluded rule and an orderPaid rule stores one row each, once per order", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule({
        id: "k",
        statuses: ["orderConcluded"],
        eventType: "orderDelivered",
      }),
      rule({
        id: "p",
        statuses: ["orderPaid"],
        eventType: "purchase",
        valueSource: "orderTotal",
        currency: null,
      }),
    ])
    const concluded = order({ status: "concluded", paymentStatus: "paid" })

    await evaluateOrderStatusRules({
      order: concluded,
      event: "orderConcluded",
      loadDetail: detail(["concluded"]),
    })
    await evaluateOrderStatusRules({
      order: concluded,
      event: "orderPaid",
      loadDetail: detail(["concluded"]),
    })

    expect(sourceEventIds()).toEqual([
      "rule:k:order:500:occurrence:orderConcluded:event:orderDelivered",
      "rule:p:order:500:occurrence:orderPaid:event:purchase",
    ])
  })

  test("a paid cancel that was refunded sends both its events", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule({
        id: "c",
        statuses: ["orderCancelled"],
        eventType: "orderCanceled",
      }),
      rule({
        id: "d",
        statuses: ["orderRefunded"],
        eventType: "orderReturned",
      }),
    ])

    await evaluateOrderStatusRules({
      order: order(),
      event: "orderCancelled",
      loadDetail: detail(["cancelled"]),
    })
    await evaluateOrderStatusRules({
      order: order(),
      event: "orderRefunded",
      loadDetail: detail(["cancelled"]),
    })

    expect(sourceEventIds()).toEqual([
      "rule:c:order:500:occurrence:orderCancelled:event:orderCanceled",
      "rule:d:order:500:occurrence:orderRefunded:event:orderReturned",
    ])
  })
})

describe("first occurrence of a status", () => {
  const shipped = rule({
    statuses: ["orderShipped"],
    eventType: "orderShipped",
  })

  test("shipped, rolled back, shipped again sends once", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([shipped])

    await evaluateOrderStatusRules({
      order: order(),
      event: "orderShipped",
      loadDetail: detail(["shipped"]),
    })
    await evaluateOrderStatusRules({
      order: order(),
      event: "orderShipped",
      loadDetail: detail(["shipped", "accepted", "shipped"]),
    })

    expect(mocks.insertPendingConversionEvent).toHaveBeenCalledTimes(1)
  })

  test("a status with no history row sends nothing", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([shipped])

    await evaluateOrderStatusRules({
      order: order(),
      event: "orderShipped",
      loadDetail: detail(["accepted"]),
    })

    expect(mocks.insertPendingConversionEvent).not.toHaveBeenCalled()
  })

  test("the history of other statuses does not count", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([shipped])

    await evaluateOrderStatusRules({
      order: order(),
      event: "orderShipped",
      loadDetail: detail(["accepted", "accepted", "shipped"]),
    })

    expect(mocks.insertPendingConversionEvent).toHaveBeenCalledTimes(1)
  })
})

describe("destinations", () => {
  test("two rules on one destination and two destinations each store their own row", async () => {
    mocks.listAdEligibleInboxesByContacts.mockResolvedValue([
      MESSENGER_INBOX,
      WHATSAPP_INBOX,
    ])
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule({ id: "m1", statuses: ["orderPaid"] }),
      rule({ id: "m2", statuses: ["orderPaid"], eventType: "orderShipped" }),
      rule({ id: "w1", statuses: ["orderPaid"], channel: "whatsapp" }),
    ])

    const stored = await evaluateOrderStatusRules({
      order: order(),
      event: "orderPaid",
      loadDetail: detail(),
    })

    expect(stored).toHaveLength(3)
    expect(
      insertedValues().map((values) => [
        values.channel,
        values.contactInboxId,
        values.sourceEventId,
      ]),
    ).toEqual([
      [
        "messenger",
        "ci-m",
        "rule:m1:order:500:occurrence:orderPaid:event:orderCreated",
      ],
      [
        "messenger",
        "ci-m",
        "rule:m2:order:500:occurrence:orderPaid:event:orderShipped",
      ],
      [
        "whatsapp",
        "ci-w",
        "rule:w1:order:500:occurrence:orderPaid:event:orderCreated",
      ],
    ])
    expect(insertedValues()[2]).toEqual(
      expect.objectContaining({
        integrationWhatsappId: "100",
        ctwaClid: "click-1",
        wabaId: "waba-1",
      }),
    )
  })
})

describe("ad gate", () => {
  const listening = () =>
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule({ statuses: ["orderPaid"] }),
    ])
  const run = () =>
    evaluateOrderStatusRules({
      order: order(),
      event: "orderPaid",
      loadDetail: detail(),
    })

  test("a contact with no ad-eligible chat stores nothing", async () => {
    listening()
    mocks.listAdEligibleInboxesByContacts.mockResolvedValue([])

    await run()

    expect(mocks.insertPendingConversionEvent).not.toHaveBeenCalled()
  })

  test("a chat whose attribution is gone stores nothing", async () => {
    listening()
    mocks.findAttributionsByAdReferral.mockResolvedValue([])

    await run()

    expect(mocks.insertPendingConversionEvent).not.toHaveBeenCalled()
  })

  test("a chat of a destination the rule does not serve is not looked up", async () => {
    listening()
    mocks.listAdEligibleInboxesByContacts.mockResolvedValue([
      { ...MESSENGER_INBOX, integrationId: "999" },
    ])

    await run()

    expect(mocks.findAttributionsByAdReferral).not.toHaveBeenCalled()
    expect(mocks.insertPendingConversionEvent).not.toHaveBeenCalled()
  })

  test("a WhatsApp click with no WABA cannot satisfy the row's CHECK and stores nothing", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule({ statuses: ["orderPaid"], channel: "whatsapp" }),
    ])
    mocks.listAdEligibleInboxesByContacts.mockResolvedValue([WHATSAPP_INBOX])
    mocks.findAttributionsByContactInboxes.mockResolvedValue([
      {
        id: "ci-w",
        wabaId: "",
        referral: { ctwaClid: "click-1" },
        integrationId: "100",
      },
    ])

    await run()

    expect(mocks.insertPendingConversionEvent).not.toHaveBeenCalled()
  })
})

describe("value snapshot", () => {
  const purchase = (valueSource: "none" | "orderTotal" | "fixed") =>
    rule({
      statuses: ["orderPaid"],
      eventType: "purchase",
      valueSource,
      currency: valueSource === "fixed" ? "USD" : null,
    })

  test("orderTotal snapshots the order's total, currency, number and lines", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([purchase("orderTotal")])

    await evaluateOrderStatusRules({
      order: order(),
      event: "orderPaid",
      loadDetail: detail(),
    })

    expect(insertedValues()).toEqual([
      expect.objectContaining({
        value: "120.5",
        currency: "USD",
        orderId: "42",
        contents: [{ id: "p1", quantity: 2, itemPrice: 60.25 }],
      }),
    ])
  })

  test("a rule with no value source sends the event without a value", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule({ statuses: ["orderShipped"], eventType: "orderShipped" }),
    ])

    await evaluateOrderStatusRules({
      order: order(),
      event: "orderShipped",
      loadDetail: detail(["shipped"]),
    })

    expect(insertedValues()).toEqual([
      expect.objectContaining({
        value: null,
        currency: null,
        contents: null,
        orderId: "42",
      }),
    ])
  })

  test.each([
    ["a Purchase with no value source", purchase("none"), order()],
    [
      "a Purchase with a fixed value, which order rules reject",
      purchase("fixed"),
      order(),
    ],
    [
      "an order whose currency is not an ISO code",
      purchase("orderTotal"),
      order({ currency: "dollars" }),
    ],
    [
      "an order whose total is not a plain amount",
      purchase("orderTotal"),
      order({ total: 1e21 }),
    ],
  ])("%s is not stored", async (_name, storedRule, storedOrder) => {
    mocks.listEnabledByTriggerType.mockResolvedValue([storedRule])

    await evaluateOrderStatusRules({
      order: storedOrder,
      event: "orderPaid",
      loadDetail: detail(),
    })

    expect(mocks.insertPendingConversionEvent).not.toHaveBeenCalled()
    expect(mocks.warn).toHaveBeenCalled()
  })
})

describe("failures", () => {
  test("a failed insert fails the transaction it runs in: the occurrence is stored with the order or not at all", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule({ id: "x", statuses: ["orderPaid"] }),
      rule({ id: "y", statuses: ["orderPaid"] }),
    ])
    mocks.insertPendingConversionEvent.mockRejectedValueOnce(
      new Error("database down"),
    )

    await expect(
      evaluateOrderStatusRules({
        order: order(),
        event: "orderPaid",
        loadDetail: detail(),
      }),
    ).rejects.toThrow("database down")
  })

  test("every read and write runs on the caller's transaction and nothing is queued here", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule({ statuses: ["orderPaid"] }),
    ])

    await evaluateOrderStatusRules({
      order: order(),
      event: "orderPaid",
      loadDetail: detail(),
    })

    expect(mocks.listEnabledByTriggerType).toHaveBeenCalledWith(
      expect.anything(),
      TX,
    )
    expect(mocks.findDetail).toHaveBeenCalledWith(expect.anything(), TX)
    expect(mocks.insertPendingConversionEvent).toHaveBeenCalledWith(
      expect.anything(),
      TX,
    )
  })

  test("an order event the destination already received (oncePerOrder) is skipped and logged, not stored", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule({ statuses: ["orderPaid"] }),
    ])
    mocks.insertPendingConversionEvent.mockResolvedValue({
      inserted: null,
      alreadySent: { by: "manual", eventId: "mc_9" },
    })

    const stored = await evaluateOrderStatusRules({
      order: order(),
      event: "orderPaid",
      loadDetail: detail(),
    })

    expect(stored).toEqual([])
    expect(mocks.info).toHaveBeenCalledWith(
      expect.objectContaining({ by: "manual", eventId: "mc_9" }),
      expect.any(String),
    )
  })

  test("a duplicate delivery stores nothing new", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule({ statuses: ["orderPaid"] }),
    ])
    mocks.insertPendingConversionEvent.mockResolvedValue({ inserted: null })

    const stored = await evaluateOrderStatusRules({
      order: order(),
      event: "orderPaid",
      loadDetail: detail(),
    })

    expect(stored).toEqual([])
  })

  test("a stored rule whose trigger no longer parses is skipped", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      {
        ...(rule({ statuses: ["orderPaid"] }) as object),
        trigger: { type: "orderStatus", statuses: [] },
      },
    ])

    await evaluateOrderStatusRules({
      order: order(),
      event: "orderPaid",
      loadDetail: detail(),
    })

    expect(mocks.insertPendingConversionEvent).not.toHaveBeenCalled()
  })
})

describe("audience", () => {
  const SECOND_PAGE_INBOX = {
    ...MESSENGER_INBOX,
    contactInboxId: "ci-m2",
    integrationId: "202",
  }
  const inboxes = [MESSENGER_INBOX, SECOND_PAGE_INBOX]
  const onSecondPage = (stored: object) =>
    ({ ...stored, integrationMessengerId: "202" }) as never

  const purchase = (id: string, audience: "adAttributed" | "everyone") =>
    rule({
      id,
      audience,
      statuses: ["orderPaid"],
      eventType: "purchase",
      valueSource: "orderTotal",
    })

  const pay = (overrides: Record<string, unknown> = {}) =>
    evaluateOrderStatusRules({
      order: order(overrides),
      event: "orderPaid",
      loadDetail: detail(),
    })

  const insertedChats = () =>
    insertedValues().map((values) => [values.contactInboxId, values.adId])

  beforeEach(() => {
    // Lists as the repository does: attributed chats, or every chat of an unfiltered channel.
    mocks.listAdEligibleInboxesByContacts.mockImplementation(
      ({ unfilteredChannels }: { unfilteredChannels: Set<string> }) =>
        Promise.resolve(
          unfilteredChannels.has("messenger") ? inboxes : [SECOND_PAGE_INBOX],
        ),
    )
    // Only the chat of the second page came from an ad.
    mocks.findAttributionsByAdReferral.mockResolvedValue([
      { id: "ci-m2", referral: { adId: "ad-9" }, integrationId: "202" },
    ])
  })

  test("an organic order stores one Purchase on the order's own chat", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      purchase("e1", "everyone"),
    ])

    await pay({ contactInboxId: "ci-m" })

    expect(insertedValues()).toEqual([
      expect.objectContaining({
        contactInboxId: "ci-m",
        integrationMessengerId: "201",
        adId: null,
        ctwaClid: null,
        wabaId: null,
        eventType: "purchase",
      }),
    ])
  })

  test("a contact with chats on two pages gets one Purchase, not two", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      purchase("e1", "everyone"),
      onSecondPage(purchase("e2", "everyone")),
    ])

    await pay({ contactInboxId: "ci-m" })

    expect(insertedChats()).toEqual([["ci-m", null]])
  })

  test("an ad rule on another chat still fires while every-customer rules are narrowed", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      purchase("e1", "everyone"),
      onSecondPage(purchase("a2", "adAttributed")),
    ])

    await pay({ contactInboxId: "ci-m" })

    expect(insertedChats()).toEqual([
      ["ci-m", null],
      ["ci-m2", "ad-9"],
    ])
    // Both groups of rules share one read of the chats and of their attribution.
    expect(mocks.listAdEligibleInboxesByContacts).toHaveBeenCalledOnce()
    expect(mocks.findAttributionsByAdReferral).toHaveBeenCalledOnce()
  })

  test("an order with no chat of its own reaches every chat of the contact", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      purchase("e1", "everyone"),
      onSecondPage(purchase("e2", "everyone")),
    ])

    await pay({ contactInboxId: null })

    expect(insertedChats()).toEqual([
      ["ci-m", null],
      ["ci-m2", "ad-9"],
    ])
  })

  test("an order from a chat no rule serves stores nothing", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      purchase("e1", "everyone"),
    ])

    await pay({ contactInboxId: "ci-webchat" })

    expect(mocks.insertPendingConversionEvent).not.toHaveBeenCalled()
  })

  test("overlapping ad and every-customer rules each store under their own key; the ledger decides what passes", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      onSecondPage(purchase("a2", "adAttributed")),
      onSecondPage(purchase("e2", "everyone")),
    ])

    await pay({ contactInboxId: "ci-m2" })
    await pay({ contactInboxId: "ci-m2" })

    const delivery = [
      "rule:a2:order:500:occurrence:orderPaid:event:purchase",
      "rule:e2:order:500:occurrence:orderPaid:event:purchase",
    ]
    // A retried delivery repeats the same two keys, so the unique index drops them.
    expect(insertedValues().map((values) => values.sourceEventId)).toEqual([
      ...delivery,
      ...delivery,
    ])
  })
})

describe("order sources", () => {
  const allSources = [
    "webshop",
    "api",
    "manual",
    "shopify",
    "woocommerce",
  ] as const

  const sentFor = async (sources: string[] | undefined) => {
    const sent: string[] = []
    for (const source of allSources) {
      mocks.insertPendingConversionEvent.mockClear()
      mocks.listEnabledByTriggerType.mockResolvedValue([
        rule({ statuses: ["orderPaid"], sources }),
      ])
      await evaluateOrderStatusRules({
        order: order({ source }),
        event: "orderPaid",
        loadDetail: detail(),
      })
      if (insertedValues().length > 0) {
        sent.push(source)
      }
    }
    return sent
  }

  test.each([
    ["absent", undefined],
    ["empty", []],
  ])("a rule with %s sources sends for every source", async (_name, sources) => {
    expect(await sentFor(sources)).toEqual([...allSources])
  })

  test.each(
    allSources,
  )("a rule for %s sends for that source only", async (source) => {
    expect(await sentFor([source])).toEqual([source])
  })
})
