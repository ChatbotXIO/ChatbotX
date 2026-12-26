import { beforeEach, describe, expect, test, vi } from "vitest"
import type { SendOfflineEventsInput } from "../src/meta-conversions/offline-event-schema"

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  lockForCreate: vi.fn(),
  // Per-row doubles behind the bulk repository methods: one call per row keeps
  // the row-level assertions below readable.
  insertIgnoreDuplicate: vi.fn(),
  findBySourceKey: vi.fn(),
  insertMany: vi.fn(),
  insertManyOrAlreadySent: vi.fn(),
  findBlockingHolders: vi.fn(),
  findBySourceKeys: vi.fn(),
  findManyByNumbers: vi.fn(),
  listNewestByContacts: vi.fn(),
  listByIdentities: vi.fn(),
  selectConnectedDestination: vi.fn(),
  listMetaDestinations: vi.fn(),
  findWorkspace: vi.fn(),
  getStoreSettings: vi.fn(),
  enqueueSend: vi.fn(),
  findEventIntegration: vi.fn(),
  buildEventPayload: vi.fn(),
  sendConversionEvent: vi.fn(),
  ensureDatasetId: vi.fn(),
  resolveToken: vi.fn(),
  logError: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
  findLedgerKeys: vi.fn(),
}))

class FakeMetaException extends Error {}

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: mocks.transaction },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  metaCapiDestinationRepository: { lockForCreate: mocks.lockForCreate },
  metaCapiEventRepository: {
    insertManyIgnoreDuplicate: mocks.insertMany,
    insertManyIgnoreDuplicateOrAlreadySent: mocks.insertManyOrAlreadySent,
    findBySourceKeys: mocks.findBySourceKeys,
  },
  conversionIdempotencyKeyRepository: { findMany: mocks.findLedgerKeys },
  conversionOrderOccurrenceRepository: {
    findBlockingHolders: mocks.findBlockingHolders,
  },
  orderOccurrenceKeyOf: (key: {
    channel: string
    metaResourceId: string
    orderId: string
    eventType: string
  }) => `${key.channel}:${key.metaResourceId}:${key.orderId}:${key.eventType}`,
  orderRepository: { findManyByNumbers: mocks.findManyByNumbers },
  contactInboxRepository: {
    listNewestForDestinationByContacts: mocks.listNewestByContacts,
  },
  contactRepository: { listByIdentities: mocks.listByIdentities },
}))
vi.mock("../src/meta-conversions/destination", () => ({
  selectConnectedDestination: mocks.selectConnectedDestination,
  listMetaDestinations: mocks.listMetaDestinations,
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { findById: mocks.findWorkspace },
}))
vi.mock("../src/ecommerce-settings/service", () => ({
  ecommerceSettingsService: { get: mocks.getStoreSettings },
}))
vi.mock("../src/meta-conversions/send-queue", () => ({
  enqueueSendBulk: mocks.enqueueSend,
}))
vi.mock("../src/meta-conversions/delivery", () => ({
  findEventIntegration: mocks.findEventIntegration,
  buildEventPayload: mocks.buildEventPayload,
}))
vi.mock("../src/meta-conversions/service", () => ({
  metaConversionsService: { ensureDatasetId: mocks.ensureDatasetId },
  resolveCapiAccessTokenForChannel: mocks.resolveToken,
}))
vi.mock("@chatbotx.io/integration-meta-conversions", () => ({
  MetaConversionsException: FakeMetaException,
  sendConversionEvent: mocks.sendConversionEvent,
  ensureDataset: vi.fn(),
  buildDatasetName: vi.fn(),
}))
vi.mock("../src/logger", () => ({
  logger: { error: mocks.logError, warn: mocks.logWarn, info: mocks.logInfo },
}))

const { sendOfflineEvents } = await import(
  "../src/meta-conversions/offline-event"
)
const { ChatbotXException } = await import("../src/errors")

const REQUEST_HASH_PATTERN = /^c2:[0-9a-f]{64}$/
const DERIVED_EVENT_ID_PATTERN = /^ord-/
const NOW = new Date("2026-12-03T12:00:00.000Z")
const DAY = 24 * 60 * 60 * 1000
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY)

const destination = {
  destinationKey: "meta:messenger:21",
  channel: "messenger" as const,
  integrationId: "9",
  metaResourceId: "page-9",
  inboxId: "21",
  datasetId: "ds-1",
  connection: "connected" as const,
}

type OfflineEventInput = SendOfflineEventsInput["events"][number]

const request = (
  events: SendOfflineEventsInput["events"],
  extra: Partial<SendOfflineEventsInput> = {},
): SendOfflineEventsInput => ({
  workspaceId: "1",
  events,
  ...extra,
})

const inStoreSale: OfflineEventInput = {
  event: "purchase",
  customer: { email: "Ana@Example.com" },
  value: "19.90",
  currency: "usd",
  eventId: "sale-1",
}

const storedRow = (overrides: object = {}) => ({
  id: "77",
  workspaceId: "1",
  integrationId: "9",
  capiStatus: "pending",
  attempt: 0,
  requestHash: null as string | null,
  ...overrides,
})

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)
  mocks.selectConnectedDestination.mockResolvedValue(destination)
  mocks.findWorkspace.mockResolvedValue({
    targetCountry: "VN",
    capiLimitedDataUse: false,
  })
  mocks.getStoreSettings.mockResolvedValue({ payments: { currency: "VND" } })
  mocks.transaction.mockImplementation((work: (tx: object) => unknown) =>
    work({ tx: true }),
  )
  mocks.lockForCreate.mockResolvedValue({
    isDisconnected: false,
    datasetId: "ds-1",
  })
  mocks.insertIgnoreDuplicate.mockImplementation((values: object) =>
    Promise.resolve(storedRow(values)),
  )
  mocks.insertMany.mockImplementation(async (values: object[], tx: object) =>
    (
      await Promise.all(
        values.map((value) => mocks.insertIgnoreDuplicate(value, tx)),
      )
    ).filter((row) => row !== null),
  )
  mocks.findBySourceKeys.mockImplementation(
    async (
      input: { sourceKeys: string[]; workspaceId: string; channel: string },
      tx: object,
    ) =>
      (
        await Promise.all(
          input.sourceKeys.map(async (sourceKey) => {
            const row = await mocks.findBySourceKey(
              {
                workspaceId: input.workspaceId,
                channel: input.channel,
                sourceKey,
              },
              tx,
            )
            return row ? { ...row, sourceKey } : null
          }),
        )
      ).filter((row) => row !== null),
  )
  mocks.findLedgerKeys.mockResolvedValue([])
  mocks.listByIdentities.mockResolvedValue([])
  mocks.listNewestByContacts.mockResolvedValue([])
  mocks.findManyByNumbers.mockResolvedValue([])
  mocks.enqueueSend.mockResolvedValue(undefined)
})

describe("sendOfflineEvents: an in-store sale", () => {
  test("is stored as an offline row with hashed identity only, then queued", async () => {
    const response = await sendOfflineEvents(
      request([inStoreSale], { createdById: "u1" }),
    )

    expect(response.results).toEqual([
      {
        index: 0,
        eventId: "sale-1",
        status: "created",
        id: "mc_77",
        deduplicated: true,
        matchedAs: "inStore",
      },
    ])
    const [values] = mocks.insertIgnoreDuplicate.mock.calls[0] ?? []
    expect(values).toMatchObject({
      workspaceId: "1",
      channel: "messenger",
      integrationId: "9",
      contactInboxId: null,
      eventName: "Purchase",
      actionSource: "physical_store",
      source: "offline",
      sourceKey: "ext:page-9:sale-1",
      value: "19.90",
      currency: "USD",
      capiStatus: "pending",
      createdById: "u1",
      datasetId: "ds-1",
    })
    expect(values.requestHash).toMatch(REQUEST_HASH_PATTERN)
    expect(values.userData.em).toHaveLength(1)
    expect(JSON.stringify(values)).not.toContain("ana@example.com")
    expect(mocks.enqueueSend).toHaveBeenCalledTimes(1)
  })

  test("takes the integration lock and inserts in one transaction", async () => {
    await sendOfflineEvents(request([inStoreSale]))

    expect(mocks.transaction).toHaveBeenCalledTimes(1)
    expect(mocks.lockForCreate).toHaveBeenCalledWith(
      { channel: "messenger", workspaceId: "1", integrationId: "9" },
      { tx: true },
    )
    expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledWith(
      expect.anything(),
      { tx: true },
    )
  })

  test("a disconnected destination refuses the insert", async () => {
    mocks.lockForCreate.mockResolvedValue({
      isDisconnected: true,
      datasetId: null,
    })

    const { results } = await sendOfflineEvents(request([inStoreSale]))

    expect(results[0]).toMatchObject({
      status: "rejected",
      error: { code: "destinationNotConnected" },
    })
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
    expect(mocks.enqueueSend).not.toHaveBeenCalled()
  })

  test("a queue failure keeps the stored event and reports it created; the sweeper redrives it", async () => {
    mocks.enqueueSend.mockRejectedValue(new Error("redis down"))

    const { results } = await sendOfflineEvents(request([inStoreSale]))

    expect(results[0]).toMatchObject({ status: "created", id: "mc_77" })
    expect(mocks.logError).toHaveBeenCalledTimes(1)
  })
})

describe("sendOfflineEvents: idempotency", () => {
  const replayOf = async (change: object) => {
    const first = await sendOfflineEvents(request([inStoreSale]))
    const stored = storedRow({
      requestHash: mocks.insertIgnoreDuplicate.mock.calls[0]?.[0].requestHash,
    })
    expect(first.results[0]?.status).toBe("created")
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceKey.mockResolvedValue(stored)
    return await sendOfflineEvents(request([{ ...inStoreSale, ...change }]))
  }

  test("the same eventId with the same content is a replay of the stored event", async () => {
    const { results } = await replayOf({})

    expect(results[0]).toMatchObject({
      status: "replayed",
      id: "mc_77",
      eventId: "sale-1",
    })
    expect(mocks.findBySourceKey).toHaveBeenCalledWith(
      {
        workspaceId: "1",
        channel: "messenger",
        sourceKey: "ext:page-9:sale-1",
      },
      { tx: true },
    )
  })

  test("a replay re-queues an event whose first attempt never got its job", async () => {
    await replayOf({})
    expect(mocks.enqueueSend).toHaveBeenCalledTimes(2)
  })

  test.each([
    ["event time", { occurredAt: daysAgo(2).toISOString() }],
    ["amount", { value: "25" }],
    ["customer", { customer: { email: "other@example.com" } }],
    ["event", { event: "lead", value: undefined, currency: undefined }],
  ])("the same eventId with another %s is a per-event conflict", async (_label, change) => {
    const { results } = await replayOf(change)

    expect(results[0]).toMatchObject({
      status: "rejected",
      error: { code: "idempotencyConflict" },
    })
  })

  test.each([
    [
      "quantity",
      { products: [{ productId: "p1", quantity: 3, price: 10 }], value: "30" },
    ],
    [
      "price",
      { products: [{ productId: "p1", quantity: 2, price: 11 }], value: "30" },
    ],
  ])("the same eventId with another line %s is a conflict", async (_label, change) => {
    const withLines = {
      ...inStoreSale,
      eventId: "lines",
      value: "30",
      products: [{ productId: "p1", quantity: 2, price: 10 }],
    }
    await sendOfflineEvents(request([withLines]))
    const hash = mocks.insertIgnoreDuplicate.mock.calls[0]?.[0].requestHash
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceKey.mockResolvedValue(storedRow({ requestHash: hash }))

    const same = await sendOfflineEvents(request([withLines]))
    const changed = await sendOfflineEvents(
      request([{ ...withLines, ...change }]),
    )

    expect(same.results[0]?.status).toBe("replayed")
    expect(changed.results[0]).toMatchObject({
      status: "rejected",
      error: { code: "idempotencyConflict" },
    })
  })

  test("a retried call without an explicit time replays: the server default is never hashed", async () => {
    const orderSale = {
      ...inStoreSale,
      eventId: undefined,
      externalOrderId: "ORD-5",
    }
    await sendOfflineEvents(request([orderSale]))
    const firstValues = mocks.insertIgnoreDuplicate.mock.calls[0]?.[0]
    vi.setSystemTime(new Date(NOW.getTime() + 60_000))
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceKey.mockResolvedValue(
      storedRow({ requestHash: firstValues.requestHash }),
    )

    const { results } = await sendOfflineEvents(request([orderSale]))

    expect(results[0]).toMatchObject({ status: "replayed", deduplicated: true })
    expect(results[0]?.eventId).toMatch(DERIVED_EVENT_ID_PATTERN)
    expect(mocks.findBySourceKey.mock.calls[0]?.[0].sourceKey).toBe(
      firstValues.sourceKey,
    )
  })

  test("without eventId or an order identifier a new id is generated and nothing is deduplicated", async () => {
    const sale = { ...inStoreSale, eventId: undefined }

    const { results } = await sendOfflineEvents(request([sale, sale]))

    expect(results.map((r) => r.deduplicated)).toEqual([false, false])
    expect(results[0]?.eventId).not.toBe(results[1]?.eventId)
  })

  test("the same eventId on two destinations is two events", async () => {
    await sendOfflineEvents(request([inStoreSale]))
    mocks.selectConnectedDestination.mockResolvedValue({
      ...destination,
      integrationId: "10",
      metaResourceId: "page-10",
      inboxId: "22",
    })
    await sendOfflineEvents(request([inStoreSale]))

    expect(
      mocks.insertIgnoreDuplicate.mock.calls.map((call) => call[0].sourceKey),
    ).toEqual(["ext:page-9:sale-1", "ext:page-10:sale-1"])
  })

  test("a channel deleted and connected again keeps its keys: the key follows the Page, not the integration row", async () => {
    await sendOfflineEvents(request([inStoreSale]))
    mocks.selectConnectedDestination.mockResolvedValue({
      ...destination,
      integrationId: "55",
    })
    await sendOfflineEvents(request([inStoreSale]))

    const keys = mocks.insertIgnoreDuplicate.mock.calls.map(
      (call) => call[0].sourceKey,
    )
    expect(keys).toEqual(["ext:page-9:sale-1", "ext:page-9:sale-1"])
  })

  test("only a key the caller can replay is reserved in the ledger: an explicit eventId and an order-derived key, not a generated one", async () => {
    await sendOfflineEvents(
      request([
        inStoreSale,
        { ...inStoreSale, eventId: undefined, orderNumber: undefined },
      ]),
    )

    const options = mocks.insertMany.mock.calls[0]?.[2] as {
      reservedSourceKeys: Set<string>
    }
    const [explicit, generated] = mocks.insertIgnoreDuplicate.mock.calls.map(
      (call) => call[0].sourceKey as string,
    )
    expect(options.reservedSourceKeys.has(explicit ?? "")).toBe(true)
    expect(options.reservedSourceKeys.has(generated ?? "")).toBe(false)
  })

  test("an event that names an order of the workspace (paid at placement) and sends no time happened when the order was placed; one with only an eventId defaults to now", async () => {
    const placedAt = daysAgo(3)
    mocks.findManyByNumbers.mockResolvedValue([
      {
        id: "o1",
        number: 5,
        total: 10,
        currency: "USD",
        createdAt: placedAt,
        paymentMethod: "stripe",
        paidAt: placedAt,
        history: [],
        items: [],
      },
    ])

    await sendOfflineEvents(
      request([
        {
          event: "purchase",
          customer: { email: "a@example.com" },
          orderNumber: 5,
        },
        { ...inStoreSale, eventId: "no-time" },
      ]),
    )

    const [byOrder, byEventId] = mocks.insertIgnoreDuplicate.mock.calls.map(
      (call) => call[0].occurredAt as Date,
    )
    expect(byOrder).toEqual(placedAt)
    expect(byEventId).toEqual(NOW)
  })

  test("a replay of an event another integration of the same Meta resource stored names that destination", async () => {
    await sendOfflineEvents(request([inStoreSale]))
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceKey.mockResolvedValue(
      storedRow({ integrationId: "10", requestHash: null }),
    )
    mocks.listMetaDestinations.mockResolvedValue([
      {
        ...destination,
        integrationId: "10",
        destinationKey: "meta:messenger:22",
      },
    ])

    const { results } = await sendOfflineEvents(request([inStoreSale]))

    expect(results[0]).toMatchObject({
      status: "replayed",
      destinationKey: "meta:messenger:22",
    })
  })

  describe("a key whose working row was pruned", () => {
    const heldBy = async (changeRequest: object = {}) => {
      // The hash a first send of the sale stored.
      await sendOfflineEvents(request([{ ...inStoreSale, ...changeRequest }]))
      const first = mocks.insertIgnoreDuplicate.mock.calls[0]?.[0]
      mocks.insertIgnoreDuplicate.mockClear()
      mocks.enqueueSend.mockClear()
      return first.requestHash as string
    }

    test("the same request is replayed from the ledger with the id of the original event, and nothing is sent", async () => {
      const requestHash = await heldBy()
      mocks.insertMany.mockResolvedValue([])
      mocks.findLedgerKeys.mockResolvedValue([
        { sourceKey: "ext:page-9:sale-1", originId: "70", requestHash },
      ])

      const { results } = await sendOfflineEvents(request([inStoreSale]))

      expect(results).toEqual([
        expect.objectContaining({
          status: "replayed",
          id: "mc_70",
          eventId: "sale-1",
        }),
      ])
      expect(mocks.enqueueSend).not.toHaveBeenCalled()
    })

    test("the same key with other content is a per-event conflict, not a new conversion", async () => {
      const requestHash = await heldBy()
      mocks.insertMany.mockResolvedValue([])
      mocks.findLedgerKeys.mockResolvedValue([
        { sourceKey: "ext:page-9:sale-1", originId: "70", requestHash },
      ])

      const { results } = await sendOfflineEvents(
        request([{ ...inStoreSale, value: "25.00" }]),
      )

      expect(results[0]).toMatchObject({
        status: "rejected",
        error: { code: "idempotencyConflict" },
      })
      expect(mocks.enqueueSend).not.toHaveBeenCalled()
    })

    test("a dry run reports the same replay and stores nothing", async () => {
      const requestHash = await heldBy()
      mocks.findLedgerKeys.mockResolvedValue([
        { sourceKey: "ext:page-9:sale-1", originId: "70", requestHash },
      ])
      mocks.insertMany.mockClear()

      const { results } = await sendOfflineEvents(
        request([inStoreSale], { dryRun: true }),
      )

      expect(results[0]).toMatchObject({ status: "replayed" })
      expect(mocks.insertMany).not.toHaveBeenCalled()
    })

    test("a genuinely different sale is still created", async () => {
      await heldBy()
      mocks.findLedgerKeys.mockResolvedValue([])

      const { results } = await sendOfflineEvents(
        request([{ ...inStoreSale, eventId: "sale-2" }]),
      )

      expect(results[0]).toMatchObject({ status: "created" })
    })
  })
})

describe("sendOfflineEvents: validation never fails the neighbours", () => {
  test("a batch reports one result per event, valid ones stored", async () => {
    const { results } = await sendOfflineEvents(
      request([
        { ...inStoreSale, eventId: "a" },
        { ...inStoreSale, eventId: "b", customer: { email: "not-an-email" } },
        { ...inStoreSale, eventId: "c", occurredAt: daysAgo(70).toISOString() },
        { ...inStoreSale, eventId: "d" },
      ]),
    )

    expect(results.map((r) => [r.index, r.status, r.error?.code])).toEqual([
      [0, "created", undefined],
      [1, "rejected", "emailInvalid"],
      [2, "rejected", "eventTooOld"],
      [3, "created", undefined],
    ])
    expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledTimes(2)
  })

  test("a batch of more than 100 events, or none, is refused whole", async () => {
    await expect(sendOfflineEvents(request([]))).rejects.toThrow()
    await expect(
      sendOfflineEvents(
        request(Array.from({ length: 101 }, () => inStoreSale)),
      ),
    ).rejects.toThrow()
  })

  test("an event without any customer is refused by the shape check", async () => {
    await expect(
      sendOfflineEvents(request([{ ...inStoreSale, customer: {} }])),
    ).rejects.toThrow()
  })

  test("pre-hashed email or phone is refused with a clear message", async () => {
    const hashed = "a".repeat(64)
    const { results } = await sendOfflineEvents(
      request([
        { ...inStoreSale, customer: { email: hashed } },
        { ...inStoreSale, customer: { phone: hashed } },
      ]),
    )

    expect(results.map((r) => r.error?.code)).toEqual([
      "customerAlreadyHashed",
      "customerAlreadyHashed",
    ])
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
  })

  test("a phone is normalized with the workspace country, a bad one refused", async () => {
    const { results } = await sendOfflineEvents(
      request([
        { ...inStoreSale, eventId: "p1", customer: { phone: "0912345678" } },
        { ...inStoreSale, eventId: "p2", customer: { phone: "12" } },
      ]),
    )

    expect(results.map((r) => r.error?.code)).toEqual([
      undefined,
      "phoneInvalid",
    ])
    expect(
      mocks.insertIgnoreDuplicate.mock.calls[0]?.[0].userData.ph,
    ).toHaveLength(1)
  })

  test.each<[string, Partial<OfflineEventInput>, string]>([
    [
      "more than 62 days old in-store",
      { occurredAt: daysAgo(63).toISOString() },
      "eventTooOld",
    ],
    [
      "in the future",
      { occurredAt: new Date(NOW.getTime() + 3_600_000).toISOString() },
      "eventInFuture",
    ],
    [
      "an order event in-store",
      { event: "orderShipped", value: undefined, currency: undefined },
      "eventNotAvailable",
    ],
    [
      "a purchase without value",
      { value: undefined, currency: undefined },
      "valueInvalid",
    ],
    ["a zero value", { value: "0" }, "valueInvalid"],
    ["an unknown currency", { currency: "ZZZ" }, "currencyInvalid"],
    [
      "a custom event without a name",
      { event: "custom", value: undefined, currency: undefined },
      "customNameRequired",
    ],
  ])("refuses %s", async (_label, change, code) => {
    const { results } = await sendOfflineEvents(
      request([{ ...inStoreSale, ...change }]),
    )

    expect(results[0]).toMatchObject({ status: "rejected", error: { code } })
  })

  test("62 days back is still accepted in-store", async () => {
    const { results } = await sendOfflineEvents(
      request([{ ...inStoreSale, occurredAt: daysAgo(61).toISOString() }]),
    )
    expect(results[0]?.status).toBe("created")
  })

  test("a lead is Lead in-store, a custom event keeps its own name", async () => {
    await sendOfflineEvents(
      request([
        { event: "lead", customer: { email: "a@example.com" }, eventId: "l" },
        {
          event: "custom",
          customName: "Loyalty card",
          customer: { email: "a@example.com" },
          eventId: "c",
        },
      ]),
    )

    expect(
      mocks.insertIgnoreDuplicate.mock.calls.map((call) => call[0].eventName),
    ).toEqual(["Lead", "Loyalty card"])
  })
})

describe("sendOfflineEvents: orders, currency and products", () => {
  test("orderNumber fills value, currency, order id and product ids from the order", async () => {
    mocks.findManyByNumbers.mockResolvedValue([
      {
        id: "901",
        number: 1042,
        total: 250.5,
        currency: "VND",
        paymentMethod: "cod",
        paidAt: null,
        history: [],
        items: [
          { productId: "p1", name: "A", quantity: 2, unitPrice: 10 },
          { productId: null, name: "Gift card", quantity: 1, unitPrice: 50.5 },
        ],
      },
    ])

    const { results } = await sendOfflineEvents(
      request([
        {
          event: "purchase",
          customer: { email: "a@example.com" },
          orderNumber: 1042,
        },
      ]),
    )

    expect(results[0]).toMatchObject({ status: "created", deduplicated: true })
    expect(mocks.findManyByNumbers).toHaveBeenCalledWith({
      workspaceId: "1",
      numbers: [1042],
    })
    expect(mocks.insertIgnoreDuplicate.mock.calls[0]?.[0]).toMatchObject({
      value: "250.5",
      currency: "VND",
      orderId: "1042",
      // The ChatbotX order itself, apart from the id Meta receives.
      storeOrderId: "901",
      contentIds: ["p1", "Gift card"],
      contents: [
        { id: "p1", quantity: 2, itemPrice: 10 },
        { id: "Gift card", quantity: 1, itemPrice: 50.5 },
      ],
      contentType: "product",
    })
  })

  describe("oncePerOrder", () => {
    const order = [
      {
        id: "901",
        number: 1042,
        total: 250.5,
        currency: "VND",
        paymentMethod: "cod",
        paidAt: null,
        history: [],
        items: [],
      },
    ]
    const holder = {
      source: "autoSend",
      originStore: "adsConversion",
      originId: "7",
    }
    const sale = {
      event: "purchase" as const,
      customer: { email: "a@example.com" },
      orderNumber: 1042,
    }

    beforeEach(() => {
      mocks.findManyByNumbers.mockResolvedValue(order)
      mocks.lockForCreate.mockResolvedValue({
        isDisconnected: false,
        datasetId: "ds-1",
        metaResourceId: "page-1",
        orderEventDedup: "oncePerOrder",
      })
    })

    test("an order event an Auto send rule already sent is answered alreadySent, with who and which event, and nothing is stored", async () => {
      mocks.insertManyOrAlreadySent.mockImplementation(
        async (values: { sourceKey: string }[]) => ({
          inserted: [],
          alreadySent: new Map([[values[0]?.sourceKey, holder]]),
        }),
      )

      const { results } = await sendOfflineEvents(request([sale]))

      expect(results[0]).toMatchObject({
        status: "alreadySent",
        alreadySent: { by: "autoSend", eventId: "ac_7" },
      })
      expect(results[0]).not.toHaveProperty("id")
      expect(results[0]).not.toHaveProperty("error")
    })

    test("a dry run answers alreadySent from the ledger, as the real call would", async () => {
      mocks.findWorkspace.mockResolvedValue({
        targetCountry: "VN",
        capiLimitedDataUse: false,
        orderEventDedup: "oncePerOrder",
      })
      mocks.findBlockingHolders.mockResolvedValue(
        new Map([["messenger:page-9:901:purchase", holder]]),
      )

      const { results } = await sendOfflineEvents(
        request([sale], { dryRun: true }),
      )

      expect(results[0]).toMatchObject({
        status: "alreadySent",
        alreadySent: { by: "autoSend", eventId: "ac_7" },
      })
      expect(mocks.insertManyOrAlreadySent).not.toHaveBeenCalled()
    })

    test("a sale that names no order takes no ledger", async () => {
      await sendOfflineEvents(request([inStoreSale]))

      expect(mocks.insertManyOrAlreadySent).not.toHaveBeenCalled()
      expect(mocks.insertMany).toHaveBeenCalledOnce()
    })
  })

  const orderWith = (items: object[]) => [
    {
      number: 7,
      total: 10,
      currency: "VND",
      paymentMethod: "cod",
      paidAt: null,
      history: [],
      items,
    },
  ]
  const purchaseOfOrder7: OfflineEventInput = {
    event: "purchase",
    customer: { email: "a@example.com" },
    orderNumber: 7,
  }

  test.each([
    ["no lines", []],
    [
      "more lines than an event carries",
      Array.from({ length: 51 }, (_, index) => ({
        productId: `p${index}`,
        name: "n",
        quantity: 1,
        unitPrice: 1,
      })),
    ],
  ])("an order with %s is sent with its value and no contents", async (_label, items) => {
    mocks.findManyByNumbers.mockResolvedValue(orderWith(items))

    const { results } = await sendOfflineEvents(request([purchaseOfOrder7]))

    expect(results[0]?.status).toBe("created")
    const [values] = mocks.insertIgnoreDuplicate.mock.calls[0] ?? []
    expect(values).toMatchObject({ value: "10", contents: null })
    expect(values.contentIds).toBeNull()
  })

  test("an order with a zero-quantity line is sent with its value and no contents", async () => {
    mocks.findManyByNumbers.mockResolvedValue(
      orderWith([{ productId: "p1", name: "A", quantity: 0, unitPrice: 1 }]),
    )

    await sendOfflineEvents(request([purchaseOfOrder7]))

    const [values] = mocks.insertIgnoreDuplicate.mock.calls[0] ?? []
    expect(values.contents).toBeNull()
  })

  test("an order line whose name is longer than the id limit is cut to it", async () => {
    mocks.findManyByNumbers.mockResolvedValue(
      orderWith([
        { productId: null, name: "x".repeat(500), quantity: 1, unitPrice: 1 },
      ]),
    )

    await sendOfflineEvents(request([purchaseOfOrder7]))

    const [values] = mocks.insertIgnoreDuplicate.mock.calls[0] ?? []
    expect(values.contents[0].id).toHaveLength(200)
    expect(values.contentIds).toEqual([values.contents[0].id])
  })

  test("an unknown order is refused, and orderNumber cannot be combined with value, currency or products", async () => {
    mocks.findManyByNumbers.mockResolvedValue([])
    const base: OfflineEventInput = {
      event: "purchase",
      customer: { email: "a@example.com" },
    }

    const { results } = await sendOfflineEvents(
      request([
        { ...base, orderNumber: 1 },
        { ...base, orderNumber: 1, value: "5" },
        { ...base, orderNumber: 1, currency: "USD" },
        {
          ...base,
          orderNumber: 1,
          products: [{ name: "x", quantity: 1, price: 1 }],
        },
      ]),
    )

    expect(results.map((r) => r.error?.code)).toEqual([
      "orderNotFound",
      "orderFieldsConflict",
      "orderFieldsConflict",
      "orderFieldsConflict",
    ])
  })

  test("the currency defaults to the store currency, once per request", async () => {
    await sendOfflineEvents(
      request([
        {
          event: "purchase",
          customer: { email: "a@example.com" },
          value: "10",
          eventId: "1",
        },
        {
          event: "purchase",
          customer: { email: "b@example.com" },
          value: "11",
          eventId: "2",
        },
      ]),
    )

    expect(
      mocks.insertIgnoreDuplicate.mock.calls.map((call) => call[0].currency),
    ).toEqual(["VND", "VND"])
    expect(mocks.getStoreSettings).toHaveBeenCalledTimes(1)
  })

  test("products without a value add up to it", async () => {
    await sendOfflineEvents(
      request([
        {
          event: "purchase",
          customer: { email: "a@example.com" },
          eventId: "p",
          products: [
            { productId: "p1", quantity: 2, price: 10.5 },
            { name: "Bag", quantity: 1, price: 4 },
          ],
        },
      ]),
    )

    expect(mocks.insertIgnoreDuplicate.mock.calls[0]?.[0]).toMatchObject({
      value: "25",
      contentIds: ["p1", "Bag"],
      contents: [
        { id: "p1", quantity: 2, itemPrice: 10.5 },
        { id: "Bag", quantity: 1, itemPrice: 4 },
      ],
    })
  })
})

describe("sendOfflineEvents: line totals use no float arithmetic", () => {
  test("0.1 + 0.2 is 0.3 and large quantities stay exact", async () => {
    await sendOfflineEvents(
      request([
        {
          event: "purchase",
          customer: { email: "a@example.com" },
          eventId: "dec",
          products: [
            { name: "A", quantity: 1, price: 0.1 },
            { name: "B", quantity: 1, price: 0.2 },
          ],
        },
        {
          event: "purchase",
          customer: { email: "a@example.com" },
          eventId: "dec2",
          products: [{ name: "C", quantity: 3, price: 19.99 }],
        },
      ]),
    )

    expect(
      mocks.insertIgnoreDuplicate.mock.calls.map((call) => call[0].value),
    ).toEqual(["0.3", "59.97"])
  })
})

describe("sendOfflineEvents: an unrepresentable price", () => {
  test("refuses that event alone; its neighbours are stored", async () => {
    const withPrice = (price: number): OfflineEventInput => ({
      event: "purchase",
      customer: { email: "a@example.com" },
      products: [{ name: "A", quantity: 1, price }],
    })

    const { results } = await sendOfflineEvents(
      request([
        { ...withPrice(10), eventId: "ok-1" },
        { ...withPrice(1e21), eventId: "huge" },
        { ...withPrice(20), eventId: "ok-2" },
      ]),
    )

    expect(results.map((r) => [r.status, r.error?.code])).toEqual([
      ["created", undefined],
      ["rejected", "valueInvalid"],
      ["created", undefined],
    ])
  })

  test("a sum beyond the value limit refuses that event alone", async () => {
    const { results } = await sendOfflineEvents(
      request([
        {
          event: "purchase",
          customer: { email: "a@example.com" },
          products: [{ name: "A", quantity: 1000, price: 9e15 }],
          eventId: "big-sum",
        },
        { ...inStoreSale, eventId: "ok" },
      ]),
    )

    expect(results.map((r) => [r.status, r.error?.code])).toEqual([
      ["rejected", "valueInvalid"],
      ["created", undefined],
    ])
  })
})

describe("sendOfflineEvents: a customer that is a contact", () => {
  const contactSale: OfflineEventInput = {
    event: "purchase",
    customer: { contact: "phone:+84912345678" },
    value: "10",
    currency: "USD",
    eventId: "c1",
  }

  const contactRow = {
    id: "c-1",
    email: "ana@example.com",
    phoneNumber: "+84912345678",
  }
  const chatRow = {
    id: "ci-5",
    contactId: "c-1",
    sourceId: "psid-1",
    referral: null,
  }

  beforeEach(() => {
    mocks.listByIdentities.mockResolvedValue([contactRow])
  })

  test("with a chat on this destination it is a chat event, matched by messaging identity", async () => {
    mocks.listNewestByContacts.mockResolvedValue([chatRow])

    const { results } = await sendOfflineEvents(request([contactSale]))

    expect(results[0]).toMatchObject({ status: "created", matchedAs: "chat" })
    expect(mocks.listByIdentities).toHaveBeenCalledWith({
      workspaceId: "1",
      ids: [],
      emails: [],
      phoneNumbers: ["+84912345678"],
    })
    expect(mocks.listNewestByContacts).toHaveBeenCalledWith({
      workspaceId: "1",
      inboxId: "21",
      contactIds: ["c-1"],
      requireCtwaClid: false,
    })
    expect(mocks.insertIgnoreDuplicate.mock.calls[0]?.[0]).toMatchObject({
      contactInboxId: "ci-5",
      actionSource: "business_messaging",
      source: "manual",
    })
  })

  test("an in-store sale for an existing contact keeps its link to that contact", async () => {
    mocks.listNewestByContacts.mockResolvedValue([])

    const { results } = await sendOfflineEvents(request([contactSale]))

    expect(results[0]).toMatchObject({
      status: "created",
      matchedAs: "inStore",
    })
    expect(mocks.insertIgnoreDuplicate.mock.calls[0]?.[0]).toMatchObject({
      contactInboxId: null,
      contactId: "c-1",
      source: "offline",
    })
  })

  test("a chat event leaves the contact link to its contact inbox", async () => {
    mocks.listNewestByContacts.mockResolvedValue([chatRow])

    await sendOfflineEvents(request([contactSale]))

    expect(mocks.insertIgnoreDuplicate.mock.calls[0]?.[0]).toMatchObject({
      contactInboxId: "ci-5",
      contactId: null,
    })
  })

  test("a chat event older than 7 days falls back to an in-store sale of the contact's email and phone", async () => {
    mocks.listNewestByContacts.mockResolvedValue([chatRow])

    const { results } = await sendOfflineEvents(
      request([{ ...contactSale, occurredAt: daysAgo(8).toISOString() }]),
    )

    expect(results[0]).toMatchObject({
      status: "created",
      matchedAs: "inStore",
    })
    const stored = mocks.insertIgnoreDuplicate.mock.calls[0]?.[0]
    expect(stored).toMatchObject({
      contactInboxId: null,
      source: "offline",
      actionSource: "physical_store",
    })
    expect(stored.userData.em).toHaveLength(1)
    expect(stored.userData.ph).toHaveLength(1)
  })

  /** The stored row of a first call, as the second call finds it under the same key. */
  const storeFirstCall = async (request1: OfflineEventInput[]) => {
    const first = await sendOfflineEvents(request(request1))
    const values = mocks.insertIgnoreDuplicate.mock.calls[0]?.[0]
    mocks.insertIgnoreDuplicate.mockReset()
    mocks.insertIgnoreDuplicate.mockResolvedValue(null)
    mocks.findBySourceKey.mockResolvedValue(storedRow(values))
    return { first, values }
  }

  const leadSixDaysOld: OfflineEventInput = {
    event: "lead",
    customer: { contact: "phone:+84912345678" },
    externalOrderId: "ORD-1",
    occurredAt: daysAgo(6).toISOString(),
  }

  test("an identical request is a replay on both sides of the 7-day chat window, reported as it was sent", async () => {
    mocks.listNewestByContacts.mockResolvedValue([chatRow])
    const { first, values } = await storeFirstCall([leadSixDaysOld])
    expect(values).toMatchObject({ eventName: "LeadSubmitted" })

    // Two days later the same lead is 8 days old: it would now go in-store.
    vi.setSystemTime(new Date(NOW.getTime() + 2 * DAY))
    const resend = await sendOfflineEvents(request([leadSixDaysOld]))

    expect(resend.results[0]).toMatchObject({
      status: "replayed",
      eventId: first.results[0]?.eventId,
      matchedAs: "chat",
      id: "mc_77",
    })
    expect(mocks.insertIgnoreDuplicate).toHaveBeenCalledTimes(1)
  })

  test("a contact that starts chatting between two identical requests still replays the first", async () => {
    mocks.listNewestByContacts.mockResolvedValue([])
    const { first } = await storeFirstCall([leadSixDaysOld])

    mocks.listNewestByContacts.mockResolvedValue([chatRow])
    const resend = await sendOfflineEvents(request([leadSixDaysOld]))

    expect(resend.results[0]).toMatchObject({
      status: "replayed",
      eventId: first.results[0]?.eventId,
      matchedAs: "inStore",
    })
  })

  test("the contact's own stored email changing does not turn an identical request into a conflict", async () => {
    mocks.listNewestByContacts.mockResolvedValue([])
    await storeFirstCall([leadSixDaysOld])

    mocks.listByIdentities.mockResolvedValue([
      { ...contactRow, email: "changed@example.com" },
    ])
    const resend = await sendOfflineEvents(request([leadSixDaysOld]))

    expect(resend.results[0]).toMatchObject({ status: "replayed" })
  })

  test.each<[string, Partial<OfflineEventInput>]>([
    ["value", { value: "11" }],
    ["occurredAt", { occurredAt: daysAgo(5).toISOString() }],
    [
      "customer email",
      {
        customer: { contact: "phone:+84912345678", email: "other@example.com" },
      },
    ],
    ["event", { event: "purchase", value: "10", currency: "USD" }],
  ])("a real change of the %s is still a conflict", async (_name, change) => {
    mocks.listNewestByContacts.mockResolvedValue([chatRow])
    await storeFirstCall([leadSixDaysOld])

    const resend = await sendOfflineEvents(
      request([{ ...leadSixDaysOld, ...change }]),
    )

    expect(resend.results[0]).toMatchObject({
      status: "rejected",
      error: { code: "idempotencyConflict" },
    })
  })

  test("a free-named event falls back to an in-store sale instead of being refused for the chat", async () => {
    mocks.listNewestByContacts.mockResolvedValue([chatRow])

    const { results } = await sendOfflineEvents(
      request([
        {
          ...contactSale,
          event: "custom",
          customName: "Loyalty Signup",
          value: undefined,
          currency: undefined,
          eventId: "c-custom",
        },
      ]),
    )

    expect(results[0]).toMatchObject({
      status: "created",
      matchedAs: "inStore",
    })
    expect(mocks.insertIgnoreDuplicate.mock.calls[0]?.[0]).toMatchObject({
      eventName: "Loyalty Signup",
      actionSource: "physical_store",
    })
  })

  test("a contact with no email or phone keeps the chat refusal: nothing to fall back to", async () => {
    mocks.listByIdentities.mockResolvedValue([
      { id: "1", email: null, phoneNumber: null },
    ])
    mocks.listNewestByContacts.mockResolvedValue([
      { ...chatRow, contactId: "1" },
    ])

    const { results } = await sendOfflineEvents(
      request([
        {
          ...contactSale,
          customer: { contact: "id:1" },
          occurredAt: daysAgo(8).toISOString(),
        },
      ]),
    )

    expect(results[0]).toMatchObject({
      status: "rejected",
      error: { code: "eventTooOld" },
    })
  })

  test("an event older than the in-store window is refused whichever way it goes", async () => {
    mocks.listNewestByContacts.mockResolvedValue([chatRow])

    const { results } = await sendOfflineEvents(
      request([{ ...contactSale, occurredAt: daysAgo(70).toISOString() }]),
    )

    expect(results[0]).toMatchObject({
      status: "rejected",
      error: { code: "eventTooOld" },
    })
  })

  test("without a usable chat it is an in-store sale matched by the contact's own email", async () => {
    mocks.listNewestByContacts.mockResolvedValue([])

    const { results } = await sendOfflineEvents(request([contactSale]))

    expect(results[0]).toMatchObject({
      status: "created",
      matchedAs: "inStore",
    })
    expect(mocks.insertIgnoreDuplicate.mock.calls[0]?.[0]).toMatchObject({
      contactInboxId: null,
      source: "offline",
      actionSource: "physical_store",
    })
    expect(
      mocks.insertIgnoreDuplicate.mock.calls[0]?.[0].userData.em,
    ).toHaveLength(1)
  })

  test("a contact with neither a chat nor an email or phone cannot be matched", async () => {
    mocks.listByIdentities.mockResolvedValue([
      { id: "123", email: null, phoneNumber: null },
    ])
    mocks.listNewestByContacts.mockResolvedValue([])

    const { results } = await sendOfflineEvents(
      request([{ ...contactSale, customer: { contact: "id:123" } }]),
    )

    expect(results[0]?.error?.code).toBe("customerNotIdentifiable")
  })

  test("a caller that may not match by email or phone gets contactNotFound for phone:/email: without a lookup, as a miss does", async () => {
    mocks.listByIdentities.mockClear()
    mocks.listByIdentities.mockResolvedValue([
      { id: "123", email: "a@b.co", phoneNumber: "+84901234567" },
    ])

    for (const contact of ["phone:+84901234567", "email:a@b.co"]) {
      const { results } = await sendOfflineEvents(
        request([{ ...contactSale, customer: { contact } }]),
        { canMatchByEmailOrPhone: false },
      )
      expect(results[0]?.error?.code).toBe("contactNotFound")
    }
    expect(mocks.listByIdentities).toHaveBeenCalledWith(
      expect.objectContaining({ emails: [], phoneNumbers: [] }),
    )
  })

  test("an unknown contact, or one a member may not see, is contactNotFound; other failures are not swallowed", async () => {
    mocks.listByIdentities.mockResolvedValueOnce([])
    const missing = await sendOfflineEvents(request([contactSale]))
    expect(missing.results[0]?.error?.code).toBe("contactNotFound")

    const denied = await sendOfflineEvents(request([contactSale]), {
      assertContactAccess: () =>
        Promise.reject(
          new ChatbotXException("Contact not found", "notFound", 404),
        ),
    })
    expect(denied.results[0]?.error?.code).toBe("contactNotFound")

    await expect(
      sendOfflineEvents(request([contactSale]), {
        assertContactAccess: () => Promise.reject(new Error("db down")),
      }),
    ).rejects.toThrow("db down")
  })

  test("a malformed identifier is contactNotFound without any lookup for it", async () => {
    const { results } = await sendOfflineEvents(
      request([{ ...contactSale, customer: { contact: "nonsense" } }]),
    )

    expect(results[0]?.error?.code).toBe("contactNotFound")
  })
})

describe("sendOfflineEvents: dryRun", () => {
  test("validates everything, stores and sends nothing, and reports readiness", async () => {
    const { results, readiness, dryRun } = await sendOfflineEvents(
      request(
        [
          inStoreSale,
          { ...inStoreSale, eventId: "bad", customer: { email: "nope" } },
        ],
        { dryRun: true },
      ),
    )

    expect(dryRun).toBe(true)
    expect(results.map((r) => r.status)).toEqual(["created", "rejected"])
    expect(results[0]).toMatchObject({ eventId: "sale-1", deduplicated: true })
    expect(results[0]?.id).toBeUndefined()
    expect(readiness).toMatchObject({
      ready: false,
      issues: [{ index: 1, code: "emailInvalid" }],
    })
    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
    expect(mocks.enqueueSend).not.toHaveBeenCalled()
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
  })

  test("a clean batch is ready, and a dry run never reserves an id", async () => {
    const { readiness } = await sendOfflineEvents(
      request([inStoreSale], { dryRun: true }),
    )
    expect(readiness).toEqual({ ready: true, issues: [] })
    expect(mocks.insertMany).not.toHaveBeenCalled()
    expect(mocks.findBySourceKeys).toHaveBeenCalledTimes(1)
  })

  test("reports what is already stored: an identical event as replayed, another as a conflict", async () => {
    await sendOfflineEvents(request([inStoreSale]))
    const hash = mocks.insertIgnoreDuplicate.mock.calls[0]?.[0].requestHash
    mocks.insertIgnoreDuplicate.mockClear()
    mocks.findBySourceKey.mockImplementation((input: { sourceKey: string }) =>
      Promise.resolve(
        input.sourceKey === "ext:page-9:sale-1"
          ? storedRow({ requestHash: hash })
          : null,
      ),
    )

    const { results, readiness } = await sendOfflineEvents(
      request(
        [
          inStoreSale,
          { ...inStoreSale, value: "99" },
          { ...inStoreSale, eventId: "fresh" },
        ],
        { dryRun: true },
      ),
    )

    expect(results.map((r) => [r.status, r.error?.code, r.id])).toEqual([
      ["replayed", undefined, "mc_77"],
      ["rejected", "idempotencyConflict", undefined],
      ["created", undefined, undefined],
    ])
    expect(readiness?.issues.map((issue) => [issue.index, issue.code])).toEqual(
      [[1, "idempotencyConflict"]],
    )
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
    expect(mocks.enqueueSend).toHaveBeenCalledTimes(1)
  })
})

describe("sendOfflineEvents: a per-request test code", () => {
  beforeEach(() => {
    mocks.findEventIntegration.mockResolvedValue({ id: "9", workspaceId: "1" })
    mocks.resolveToken.mockResolvedValue({
      accessToken: "tok",
      source: "oauth",
    })
    mocks.ensureDatasetId.mockResolvedValue("ds-1")
    mocks.buildEventPayload.mockReturnValue({ event: { shaped: true } })
    mocks.sendConversionEvent.mockResolvedValue(undefined)
  })

  test("sends to Test Events with that code and stores nothing", async () => {
    const { results } = await sendOfflineEvents(
      request([inStoreSale], { testEventCode: "TEST123" }),
    )

    expect(results[0]).toMatchObject({ status: "created", testSent: true })
    expect(results[0]?.id).toBeUndefined()
    expect(mocks.sendConversionEvent).toHaveBeenCalledWith(
      expect.objectContaining({ testEventCode: "TEST123" }),
    )
    expect(mocks.buildEventPayload).toHaveBeenCalledWith(
      expect.objectContaining({
        eventName: "Purchase",
        actionSource: "physical_store",
        eventId: "test:sale-1",
      }),
    )
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
    expect(mocks.enqueueSend).not.toHaveBeenCalled()
    expect(mocks.logInfo).toHaveBeenCalledWith(
      expect.objectContaining({
        datasetId: "ds-1",
        eventId: "test:sale-1",
        eventName: "Purchase",
      }),
      "Meta CAPI test event sent",
    )
  })

  test("Meta's refusal is that event's result, with Meta's message", async () => {
    mocks.sendConversionEvent.mockRejectedValue(
      new FakeMetaException("Invalid test code"),
    )

    const { results } = await sendOfflineEvents(
      request([inStoreSale], { testEventCode: "TEST123" }),
    )

    expect(results[0]).toMatchObject({
      status: "rejected",
      error: { code: "testEventFailed", message: "Invalid test code" },
    })
    expect(mocks.logWarn).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: "test:sale-1" }),
      "Meta CAPI test event failed",
    )
    expect(mocks.logWarn.mock.calls[0]?.[0]).not.toHaveProperty("err")
    expect(mocks.logInfo).not.toHaveBeenCalledWith(
      expect.anything(),
      "Meta CAPI test event sent",
    )
  })

  test("a test call takes at most 10 events and asks Meta for none of them", async () => {
    const events = Array.from({ length: 11 }, (_, index) => ({
      ...inStoreSale,
      eventId: `sale-${index}`,
    }))

    await expect(
      sendOfflineEvents(request(events, { testEventCode: "TEST123" })),
    ).rejects.toMatchObject({ code: "testBatchTooLarge" })
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.findEventIntegration).not.toHaveBeenCalled()
  })

  test("a real call is not capped at 10", async () => {
    const events = Array.from({ length: 11 }, (_, index) => ({
      ...inStoreSale,
      eventId: `sale-${index}`,
    }))

    const { results } = await sendOfflineEvents(request(events, {}))

    expect(results).toHaveLength(11)
  })

  test("test requests run at most 4 at a time", async () => {
    let inFlight = 0
    let peak = 0
    mocks.sendConversionEvent.mockImplementation(async () => {
      inFlight++
      peak = Math.max(peak, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 5))
      inFlight--
    })
    const events = Array.from({ length: 10 }, (_, index) => ({
      ...inStoreSale,
      eventId: `sale-${index}`,
    }))

    const { results } = await sendOfflineEvents(
      request(events, { testEventCode: "TEST123" }),
    )

    expect(results.map((result) => result.status)).toEqual(
      new Array(10).fill("created"),
    )
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(4)
  })

  test("a destination whose integration is gone is not connected, and nothing is stored", async () => {
    mocks.findEventIntegration.mockResolvedValue(null)

    await expect(
      sendOfflineEvents(request([inStoreSale], { testEventCode: "TEST123" })),
    ).rejects.toMatchObject({ code: "destinationNotConnected" })
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(mocks.insertIgnoreDuplicate).not.toHaveBeenCalled()
    expect(mocks.insertMany).not.toHaveBeenCalled()
  })

  test("an unreadable stored credential is a destination that is not connected", async () => {
    const { ZodError } = await import("zod")
    mocks.resolveToken.mockRejectedValue(new ZodError([]))

    await expect(
      sendOfflineEvents(request([inStoreSale], { testEventCode: "TEST123" })),
    ).rejects.toMatchObject({ code: "destinationNotConnected" })
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
  })

  test("Meta refusing to create the dataset is a declared testEventFailed", async () => {
    mocks.ensureDatasetId.mockRejectedValue(
      new FakeMetaException("Missing permission"),
    )

    await expect(
      sendOfflineEvents(request([inStoreSale], { testEventCode: "TEST123" })),
    ).rejects.toMatchObject({
      code: "testEventFailed",
      message: "Missing permission",
    })
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
  })

  test("a malformed code never sends: the shape check refuses it", async () => {
    await expect(
      sendOfflineEvents(request([inStoreSale], { testEventCode: "bad code!" })),
    ).rejects.toThrow()
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
  })
})

describe("sendOfflineEvents: a constant number of queries and queue calls", () => {
  const counted = () =>
    [
      mocks.findWorkspace,
      mocks.getStoreSettings,
      mocks.selectConnectedDestination,
      mocks.listByIdentities,
      mocks.listNewestByContacts,
      mocks.findManyByNumbers,
      mocks.transaction,
      mocks.lockForCreate,
      mocks.insertMany,
      mocks.findBySourceKeys,
      mocks.enqueueSend,
    ].map((fn) => fn.mock.calls.length)

  const batch = (size: number): OfflineEventInput[] =>
    Array.from(
      { length: size },
      (_, index): OfflineEventInput => ({
        event: "purchase",
        // A mix that touches every lookup: a contact, an order, a store-currency default.
        customer: {
          contact: `phone:+8491234${String(index).padStart(4, "0")}`,
        },
        ...(index % 2 === 1 ? { orderNumber: 1000 + index } : { value: "10" }),
        eventId: `bulk-${index}`,
      }),
    )

  const arrange = (size: number) => {
    vi.clearAllMocks()
    const events = batch(size)
    mocks.selectConnectedDestination.mockResolvedValue(destination)
    mocks.findWorkspace.mockResolvedValue({
      targetCountry: "VN",
      capiLimitedDataUse: false,
    })
    mocks.getStoreSettings.mockResolvedValue({ payments: { currency: "VND" } })
    mocks.transaction.mockImplementation((work: (tx: object) => unknown) =>
      work({ tx: true }),
    )
    mocks.lockForCreate.mockResolvedValue({
      isDisconnected: false,
      datasetId: "ds-1",
    })
    mocks.insertMany.mockImplementation((values: object[]) =>
      Promise.resolve(
        values.map((value, index) =>
          storedRow({ ...value, id: `${index + 1}` }),
        ),
      ),
    )
    mocks.findBySourceKeys.mockResolvedValue([])
    mocks.listNewestByContacts.mockResolvedValue([])
    mocks.listByIdentities.mockResolvedValue(
      events.map((event, index) => ({
        id: `${index + 1}`,
        email: `c${index}@example.com`,
        phoneNumber: event.customer.contact?.slice("phone:".length),
      })),
    )
    mocks.findManyByNumbers.mockResolvedValue(
      events.flatMap((event) =>
        event.orderNumber === undefined
          ? []
          : [
              {
                number: event.orderNumber,
                total: 5,
                currency: "VND",
                paymentMethod: "cod",
                paidAt: null,
                history: [],
                items: [],
              },
            ],
      ),
    )
    return events
  }

  test("1 event and 100 events cost the same: one lookup each, one transaction, one insert, one lock, one queue call", async () => {
    const single = await sendOfflineEvents(request(arrange(1)))
    const one = counted()
    const hundred = await sendOfflineEvents(request(arrange(100)))

    expect(single.results[0]?.status).toBe("created")
    expect(
      hundred.results.filter((result) => result.status === "created"),
    ).toHaveLength(100)
    expect(counted()).toEqual(one)
    expect(one.every((count) => count === 1)).toBe(true)
    expect(mocks.insertMany.mock.calls[0]?.[0]).toHaveLength(100)
    expect(mocks.enqueueSend.mock.calls[0]?.[0]).toHaveLength(100)
  })
})
