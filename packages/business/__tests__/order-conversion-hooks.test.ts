import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  recordOrderOccurrences: vi.fn(),
  enqueuePendingConversionEvents: vi.fn(),
  findDetail: vi.fn(),
  findByIds: vi.fn(),
  emitOrderStatus: vi.fn(),
  emitProductOrdered: vi.fn(),
  notificationAdd: vi.fn(),
  findByExternalIdForUpdate: vi.fn(),
  nextOrderNumber: vi.fn(),
  insert: vi.fn(),
  insertItems: vi.fn(),
  insertHistory: vi.fn(),
  update: vi.fn(),
  deleteItems: vi.fn(),
  findForUpdate: vi.fn(),
  transitionStatus: vi.fn(),
  settingsGet: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    transaction: (work: (tx: unknown) => unknown) => work({ tx: true }),
  },
  isUniqueViolationError: vi.fn(() => false),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  orderRepository: {
    findDetail: mocks.findDetail,
    findByExternalIdForUpdate: mocks.findByExternalIdForUpdate,
    insert: mocks.insert,
    insertItems: mocks.insertItems,
    insertHistory: mocks.insertHistory,
    update: mocks.update,
    deleteItems: mocks.deleteItems,
    findForUpdate: mocks.findForUpdate,
    transitionStatus: mocks.transitionStatus,
  },
  productRepository: { findByIds: mocks.findByIds },
  ecommerceSettingsRepository: { nextOrderNumber: mocks.nextOrderNumber },
}))
vi.mock("@chatbotx.io/events", () => ({
  emitOrderStatus: mocks.emitOrderStatus,
  emitProductOrdered: mocks.emitProductOrdered,
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  getNewOrderNotificationJobId: (id: string) => `new-order-${id}`,
  IntegrationJobAction: {},
  integrationQueue: {},
  NotificationJobAction: { notifyNewOrder: "notifyNewOrder" },
  notificationQueue: { add: mocks.notificationAdd },
}))
// Ads attribution is not what these tests are about.
vi.mock("../src/ads-attribution/recount-enqueue", () => ({
  enqueueOrderRecount: async () => undefined,
}))
vi.mock("../src/ads-conversion/service", () => ({
  adsConversionService: {
    recordOrderOccurrences: mocks.recordOrderOccurrences,
    enqueuePendingConversionEvents: mocks.enqueuePendingConversionEvents,
  },
}))
vi.mock("../src/conversation/service", () => ({ conversationService: {} }))
vi.mock("../src/discount-code/service", () => ({ discountCodeService: {} }))
vi.mock("../src/ecommerce-settings/service", () => ({
  ecommerceSettingsService: { get: mocks.settingsGet },
}))
vi.mock("../src/message/service", () => ({ messageService: {} }))
vi.mock("../src/order-payment/settle", () => ({
  assertDeletableWithPayments: vi.fn(),
  settlePaymentsForCancel: vi.fn(),
}))
vi.mock("../src/workspace/service", () => ({ workspaceService: {} }))
vi.mock("../src/order/customer-messages", () => ({
  buildOrderConfirmationText: vi.fn(),
  buildOrderStatusText: vi.fn(),
}))
vi.mock("../src/order/message-language", () => ({
  resolveCustomerMessageLanguage: vi.fn(),
}))
vi.mock("../src/logger", () => ({
  logger: { warn: mocks.warn, error: mocks.error, info: vi.fn() },
}))

const { orderService } = await import("../src/order/service")
const { conversionEventsOf, mirroredPlacementEvents, silentMarkerAfter } =
  await import("../src/order/conversion-events")

const order = (overrides: Record<string, unknown> = {}) =>
  ({
    id: "500",
    workspaceId: "1",
    contactId: "9",
    contactInboxId: null,
    number: 42,
    status: "pending",
    paymentMethod: "cod",
    paymentStatus: "unpaid",
    paidAt: null,
    ...overrides,
  }) as never

const detail = {
  id: "500",
  number: 42,
  source: "builder",
  total: 100,
  currency: "USD",
  discountCode: null,
  channel: null,
  conversationId: null,
  items: [],
  history: [],
}

const afterStatusChange = (input: Record<string, unknown>) =>
  // biome-ignore lint/complexity/useLiteralKeys: reaching a private method
  orderService["afterStatusChange"](input as never)

/** The events each transaction recorded, in order. */
const recorded = () =>
  mocks.recordOrderOccurrences.mock.calls.map(([, input]) => input.events)
const emitted = () => mocks.emitOrderStatus.mock.calls.map(([event]) => event)

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(orderService, "invalidateCacheTags").mockResolvedValue(undefined)
  mocks.findDetail.mockResolvedValue(detail)
  mocks.findByIds.mockResolvedValue([])
  mocks.notificationAdd.mockResolvedValue(undefined)
  mocks.settingsGet.mockRejectedValue(new Error("no settings in this test"))
  mocks.recordOrderOccurrences.mockResolvedValue([])
  mocks.enqueuePendingConversionEvents.mockResolvedValue(undefined)
})

describe("which order events a write makes happen", () => {
  test("a cash order is placed: newOrder, which also covers orderUnpaid", () => {
    expect(conversionEventsOf({ order: order(), from: null })).toEqual([
      "newOrder",
    ])
  })

  test("an online order waiting for payment is only orderUnpaid", () => {
    expect(
      conversionEventsOf({
        order: order({ paymentMethod: "stripe", paymentStatus: "unpaid" }),
        from: null,
      }),
    ).toEqual(["orderUnpaid"])
  })

  test.each([
    ["accepted", "orderAccepted"],
    ["shipped", "orderShipped"],
    ["concluded", "orderConcluded"],
    ["cancelled", "orderCancelled"],
  ] as const)("a move to %s is %s", (status, event) => {
    expect(
      conversionEventsOf({
        order: order({ status, paymentStatus: "paid" }),
        from: "pending",
      }),
    ).toEqual([event])
  })

  test("a paid cancel that refunded is the cancel and the refund", () => {
    expect(
      conversionEventsOf({
        order: order({
          status: "cancelled",
          paymentMethod: "stripe",
          paymentStatus: "paid",
          paidAt: new Date(),
        }),
        from: "accepted",
        refunded: true,
      }),
    ).toEqual(["orderCancelled", "orderRefunded"])
  })

  test("the cancel of an online order that was never paid is nothing", () => {
    expect(
      conversionEventsOf({
        order: order({
          status: "cancelled",
          paymentMethod: "stripe",
          paymentStatus: "unpaid",
        }),
        from: "pending",
      }),
    ).toEqual([])
  })

  test("a concluded cash order that was set paid is the status and orderPaid", () => {
    expect(
      conversionEventsOf({
        order: order({ status: "concluded", paymentStatus: "paid" }),
        from: "shipped",
        paid: true,
      }),
    ).toEqual(["orderConcluded", "orderPaid"])
  })

  test("a mirrored order new to the live feed announces its placement, status and payment", () => {
    expect(
      mirroredPlacementEvents(
        order({ status: "shipped", paymentStatus: "paid" }),
      ),
    ).toEqual(["newOrder", "orderShipped", "orderPaid"])
    expect(mirroredPlacementEvents(order())).toEqual(["newOrder"])
  })

  test("the silent marker is set by a history sync that wrote something, kept by one that wrote nothing, cleared by a live write", () => {
    const now = new Date("2026-12-04T10:00:00Z")
    const held = new Date("2026-12-01T10:00:00Z")

    expect(
      silentMarkerAfter({ announce: false, held: null, wrote: true, now }),
    ).toBe(now)
    expect(silentMarkerAfter({ announce: false, held, wrote: true, now })).toBe(
      held,
    )
    expect(
      silentMarkerAfter({ announce: false, held: null, wrote: false, now }),
    ).toBeNull()
    expect(
      silentMarkerAfter({ announce: true, held, wrote: true, now }),
    ).toBeNull()
  })
})

describe("what the announcement still emits after the commit", () => {
  test("an online order waiting for payment emits no trigger or webhook", async () => {
    await afterStatusChange({
      order: order({ paymentMethod: "stripe", paymentStatus: "unpaid" }),
      from: null,
    })

    expect(mocks.emitOrderStatus).not.toHaveBeenCalled()
    expect(mocks.emitProductOrdered).not.toHaveBeenCalled()
    expect(mocks.notificationAdd).not.toHaveBeenCalled()
  })

  test("a cash order emits newOrder", async () => {
    await afterStatusChange({ order: order(), from: null })

    expect(emitted()).toEqual(["newOrder"])
  })

  test("an online order emits orderPaid and newOrder when its payment comes in, and queues what its transaction stored", async () => {
    const stored = [{ id: "ac-1", workspaceId: "1" }] as never

    await orderService.afterPaid(
      order({ paymentMethod: "stripe", paymentStatus: "paid" }),
      stored,
    )

    expect(emitted()).toEqual(["orderPaid", "newOrder"])
    expect(
      mocks.enqueuePendingConversionEvents,
    ).toHaveBeenCalledExactlyOnceWith(stored)
  })

  test("the cancel of an online order that was never paid emits nothing", async () => {
    await afterStatusChange({
      order: order({
        status: "cancelled",
        paymentMethod: "stripe",
        paymentStatus: "unpaid",
      }),
      from: "pending",
    })

    expect(mocks.emitOrderStatus).not.toHaveBeenCalled()
  })

  test("a concluded cash order emits only the status event", async () => {
    await afterStatusChange({
      order: order({ status: "concluded", paymentStatus: "paid" }),
      from: "shipped",
      paid: true,
    })

    expect(emitted()).toEqual(["orderConcluded"])
  })
})

describe("delivering a cash order records its occurrences in the move's transaction", () => {
  const conclude = async (current: Record<string, unknown>) => {
    mocks.findForUpdate.mockResolvedValue(
      order({ status: "shipped", source: "builder", ...current }),
    )
    mocks.transitionStatus.mockResolvedValue(
      order({
        status: "concluded",
        paymentStatus: current.paymentStatus === "paid" ? "paid" : "paid",
        paymentMethod: current.paymentMethod,
        paidAt: current.paymentMethod === "stripe" ? new Date() : null,
      }),
    )
    mocks.insertHistory.mockResolvedValue(undefined)
    await orderService.conclude({
      workspaceId: "1",
      orderId: "500",
      actor: { type: "system" },
    } as never)
  }

  test("sets the order paid, which counts as a sale for Auto send", async () => {
    await conclude({ paymentMethod: "cod", paymentStatus: "unpaid" })

    expect(mocks.transitionStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        values: expect.objectContaining({ paymentStatus: "paid" }),
      }),
      expect.anything(),
    )
    expect(recorded()).toEqual([["orderConcluded", "orderPaid"]])
    expect(mocks.recordOrderOccurrences).toHaveBeenCalledWith(
      { tx: true },
      expect.anything(),
    )
    expect(emitted()).toEqual(["orderConcluded"])
  })

  test("an order that was already paid is not paid again", async () => {
    await conclude({ paymentMethod: "cod", paymentStatus: "paid" })

    expect(recorded()).toEqual([["orderConcluded"]])
  })

  test("an online order is paid by its payment, never by its delivery", async () => {
    await conclude({ paymentMethod: "stripe", paymentStatus: "paid" })

    expect(recorded()).toEqual([["orderConcluded"]])
  })

  test("the stored rows are queued only after the transaction, and a recording failure fails the move", async () => {
    const stored = [{ id: "ac-1", workspaceId: "1" }]
    mocks.recordOrderOccurrences.mockResolvedValue(stored)
    await conclude({ paymentMethod: "cod", paymentStatus: "unpaid" })
    expect(
      mocks.enqueuePendingConversionEvents,
    ).toHaveBeenCalledExactlyOnceWith(stored)

    mocks.enqueuePendingConversionEvents.mockClear()
    mocks.emitOrderStatus.mockClear()
    mocks.recordOrderOccurrences.mockRejectedValue(
      new Error("rules unavailable"),
    )
    await expect(
      conclude({ paymentMethod: "cod", paymentStatus: "unpaid" }),
    ).rejects.toThrow("rules unavailable")
    expect(mocks.enqueuePendingConversionEvents).not.toHaveBeenCalled()
    expect(mocks.emitOrderStatus).not.toHaveBeenCalled()
  })
})

/** The order events the sync handed to the occurrence recorder, whatever the number of calls (the recorder itself stores nothing for none). */
const occurrencesAnnounced = (): unknown[] =>
  mocks.recordOrderOccurrences.mock.calls.flatMap(
    (call: unknown[]) => (call[1] as { events: unknown[] }).events,
  )

describe("Shopify and WooCommerce orders", () => {
  const sync = (announce: boolean, status: "shipped" | "pending" = "shipped") =>
    orderService.syncExternal({
      workspaceId: "1",
      source: "shopify",
      externalId: "ext-1",
      announce,
      values: {
        contactId: "9",
        conversationId: "conv-1",
        paymentMethod: "cod",
        paymentStatus: "paid",
        currency: "USD",
      } as never,
      items: [],
      status,
      nextStatus: (_current, incoming) => incoming,
    })

  beforeEach(() => {
    mocks.findByExternalIdForUpdate.mockResolvedValue(null)
    mocks.nextOrderNumber.mockResolvedValue(42)
    mocks.insertItems.mockResolvedValue([])
    mocks.deleteItems.mockResolvedValue(undefined)
    mocks.insertHistory.mockResolvedValue(undefined)
    mocks.insert.mockResolvedValue(
      order({ status: "shipped", paymentStatus: "paid", paymentMethod: "cod" }),
    )
  })

  test("a history sync records nothing and marks the order as silently synced", async () => {
    await sync(false)

    expect(mocks.recordOrderOccurrences).not.toHaveBeenCalled()
    expect(mocks.insert).toHaveBeenCalledWith(
      expect.objectContaining({ silentlySyncedAt: expect.any(Date) }),
      expect.anything(),
    )
    expect(
      mocks.enqueuePendingConversionEvents,
    ).toHaveBeenCalledExactlyOnceWith([])
  })

  test("a live paid order records its creation, its status, then its first payment in the sync's transaction", async () => {
    await sync(true)

    expect(recorded()).toEqual([["newOrder", "orderShipped", "orderPaid"]])
    expect(mocks.insert).toHaveBeenCalledWith(
      expect.not.objectContaining({ silentlySyncedAt: expect.anything() }),
      expect.anything(),
    )
  })

  test("a live order with no contact records through the same call, which skips it", async () => {
    mocks.insert.mockResolvedValue(
      order({ status: "shipped", paymentStatus: "paid", contactId: null }),
    )

    await sync(true)

    expect(mocks.recordOrderOccurrences).toHaveBeenCalledWith(
      { tx: true },
      expect.objectContaining({
        order: expect.objectContaining({ contactId: null }),
      }),
    )
  })

  describe("an order that already exists", () => {
    const existing = (overrides: Record<string, unknown>) =>
      order({
        status: "shipped",
        paymentStatus: "paid",
        paymentMethod: "cod",
        createdAt: new Date(),
        silentlySyncedAt: null,
        ...overrides,
      })

    const syncExisting = async (
      current: Record<string, unknown>,
      announce = true,
    ) => {
      mocks.findByExternalIdForUpdate.mockResolvedValue(existing(current))
      mocks.update.mockImplementation(
        async ({ values }: { values: Record<string, unknown> }) =>
          existing({ ...current, ...values }),
      )
      await sync(announce)
    }

    test("a live write after a silent sync announces what the sync swallowed, once, and clears the marker", async () => {
      await syncExisting({ silentlySyncedAt: new Date() })

      expect(recorded()).toEqual([["newOrder", "orderShipped", "orderPaid"]])
      expect(mocks.update).toHaveBeenCalledWith(
        expect.objectContaining({
          values: expect.objectContaining({ silentlySyncedAt: null }),
        }),
        expect.anything(),
      )
    })

    test("a silently synced order older than Meta accepts is cleared without announcing", async () => {
      await syncExisting({
        silentlySyncedAt: new Date(),
        createdAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
      })

      expect(occurrencesAnnounced()).toEqual([])
      expect(mocks.update).toHaveBeenCalledWith(
        expect.objectContaining({
          values: expect.objectContaining({ silentlySyncedAt: null }),
        }),
        expect.anything(),
      )
    })

    test("a live write that changes nothing records nothing", async () => {
      await syncExisting({})

      expect(occurrencesAnnounced()).toEqual([])
    })

    test("a second history sync keeps the first marker", async () => {
      const first = new Date("2026-12-01T00:00:00Z")
      mocks.findByExternalIdForUpdate.mockResolvedValue(
        existing({
          status: "pending",
          paymentStatus: "unpaid",
          silentlySyncedAt: first,
        }),
      )
      mocks.update.mockImplementation(
        async ({ values }: { values: Record<string, unknown> }) =>
          existing({ ...values }),
      )

      await sync(false)

      expect(mocks.update).toHaveBeenCalledWith(
        expect.objectContaining({
          values: expect.objectContaining({ silentlySyncedAt: first }),
        }),
        expect.anything(),
      )
      expect(occurrencesAnnounced()).toEqual([])
    })
  })
})
