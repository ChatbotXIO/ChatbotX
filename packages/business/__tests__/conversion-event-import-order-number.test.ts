import { beforeEach, describe, expect, test, vi } from "vitest"

// The order-number column of a conversion import: a row that names a ChatbotX
// order (`Order.number`) stores `storeOrderId` so the D2a `oncePerOrder` ledger
// covers it exactly like the offline API; a free-text order id never does.
// Database access is faked: the store itself is covered by the DB-backed tests.

const mocks = vi.hoisted(() => ({
  loadOrderFieldsByNumber: vi.fn(),
  previewEventRows: vi.fn(),
  storeEventRows: vi.fn(),
  enqueueWaiting: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  contactInboxRepository: {
    listForDestinationBySourceIds: vi.fn(async () => []),
    listNewestForDestinationByContacts: vi.fn(async () => []),
  },
  contactRepository: { listByIdentities: vi.fn(async () => []) },
}))
vi.mock("../src/ecommerce-settings/service", () => ({
  ecommerceSettingsService: {
    get: async () => ({ payments: { currency: "USD" } }),
  },
}))
vi.mock("../src/workspace/service", () => ({ workspaceService: {} }))
vi.mock("../src/meta-conversions/destination", () => ({
  listMetaDestinations: vi.fn(),
}))
vi.mock("../src/meta-conversions/order-fields", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../src/meta-conversions/order-fields")
  >()),
  loadOrderFieldsByNumber: mocks.loadOrderFieldsByNumber,
}))
vi.mock("../src/meta-conversions/bulk-store", () => ({
  previewEventRows: mocks.previewEventRows,
  storeEventRows: mocks.storeEventRows,
  enqueueWaiting: mocks.enqueueWaiting,
}))
vi.mock("../src/meta-conversions/send-queue", () => ({
  sendQueueHasRoom: async () => true,
}))

const { processConversionEventImportBatch } = await import(
  "../src/meta-conversions/conversion-event-import"
)
type Context = Parameters<typeof processConversionEventImportBatch>[0]
type Rows = Parameters<typeof processConversionEventImportBatch>[1]

const NOW = new Date("2026-11-20T12:00:00.000Z")
const occurredAt = new Date("2026-11-19T12:00:00.000Z")

const lines = [{ id: "sku-1", quantity: 2, itemPrice: "10.00" }]

const order = (number: number) => ({
  id: `order-id-${number}`,
  value: "49.90",
  currency: "USD",
  contentIds: ["sku-1"],
  contents: lines,
  orderId: String(number),
  placedAt: occurredAt,
  paymentMethod: "online" as const,
  paidAt: occurredAt,
  statusTimes: {},
})

const context = (overrides: Partial<Context["settings"]> = {}): Context => ({
  importId: "imp-1",
  claimToken: "claim",
  workspaceId: "ws-1",
  userId: null,
  destination: {
    channel: "messenger",
    inboxId: "inbox-1",
    integrationId: "int-1",
    metaResourceId: "page-1",
  } as Context["destination"],
  targetCountry: "US",
  orderEventDedup: "oncePerOrder",
  settings: { allowDuplicates: false, dryRun: false, ...overrides },
  now: NOW,
  storeCurrency: async () => "USD",
  seenSourceKeys: new Set(),
  seenOrderOccurrences: new Set(),
})

const row = (rowNumber: number, extra: Partial<Rows[number]> = {}) => ({
  rowNumber,
  eventName: "purchase",
  occurredAt,
  email: `buyer${rowNumber}@example.com`,
  eventId: `e-${rowNumber}`,
  ...extra,
})

const undated = (
  rowNumber: number,
  extra: Partial<Rows[number]> = {},
): Rows[number] => ({ ...row(rowNumber, extra), occurredAt: undefined })

const created = { status: "created" as const, row: null }
const storedValues = (call = 0) =>
  (
    mocks.storeEventRows.mock.calls[call]?.[0].rows as {
      toValues: (datasetId: string | null) => { storeOrderId: string | null }
    }[]
  ).map((bulk) => bulk.toValues(null).storeOrderId)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.loadOrderFieldsByNumber.mockResolvedValue(
    new Map([
      [1042, order(1042)],
      [7, order(7)],
    ]),
  )
  mocks.previewEventRows.mockImplementation(async ({ rows }) =>
    rows.map(() => created),
  )
  mocks.storeEventRows.mockImplementation(async ({ rows }) =>
    rows.map(() => created),
  )
})

describe("conversion import order number", () => {
  test("a resolved order number stores the ChatbotX order id and takes the ledger", async () => {
    const outcomes = await processConversionEventImportBatch(context(), [
      row(2, { orderNumber: 1042 }),
    ])

    expect(outcomes[0]?.reason).toBe("offline")
    expect(storedValues()).toEqual(["order-id-1042"])
  })

  test("one order lookup serves the whole batch", async () => {
    await processConversionEventImportBatch(context(), [
      row(2, { orderNumber: 1042 }),
      row(3, { orderNumber: 7 }),
      row(4),
    ])

    expect(mocks.loadOrderFieldsByNumber).toHaveBeenCalledTimes(1)
    expect(mocks.loadOrderFieldsByNumber).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      orderNumbers: [1042, 7],
    })
  })

  test("an unknown order number rejects only that row as orderNotFound", async () => {
    const outcomes = await processConversionEventImportBatch(context(), [
      row(2, { orderNumber: 999 }),
      row(3, { orderNumber: 7 }),
    ])

    expect(outcomes[0]).toMatchObject({
      rowNumber: 2,
      reason: "orderNotFound",
      error: { code: "orderNotFound" },
    })
    expect(outcomes[1]?.reason).toBe("offline")
    expect(storedValues()).toEqual(["order-id-7"])
  })

  test("the order's products ride on the stored event like the offline API", async () => {
    await processConversionEventImportBatch(context(), [
      row(2, { orderNumber: 1042 }),
      row(3, { orderId: "SO-1", value: "10", currency: "USD" }),
    ])

    const values = (
      mocks.storeEventRows.mock.calls[0]?.[0].rows as {
        toValues: (d: null) => {
          contentType: string | null
          contentIds: string[] | null
          contents: unknown
        }
      }[]
    ).map((bulk) => bulk.toValues(null))
    expect(values[0]).toMatchObject({
      contentType: "product",
      contentIds: ["sku-1"],
      contents: lines,
    })
    expect(values[1]).toMatchObject({
      contentType: null,
      contentIds: null,
      contents: null,
    })
  })

  test("every stored row carries its row number in the file, so the event can say where it came from", async () => {
    await processConversionEventImportBatch(context(), [
      row(2, { orderNumber: 1042 }),
      row(9, { orderId: "SO-1", value: "10", currency: "USD" }),
    ])

    const rows = mocks.storeEventRows.mock.calls[0]?.[0].rows as {
      toValues: (d: null) => { importId: string; importRow: number }
    }[]
    expect(rows.map((bulk) => bulk.toValues(null))).toEqual([
      expect.objectContaining({ importId: "imp-1", importRow: 2 }),
      expect.objectContaining({ importId: "imp-1", importRow: 9 }),
    ])
  })

  test("an empty event time is the order's occurrence time for the event", async () => {
    mocks.loadOrderFieldsByNumber.mockResolvedValue(
      new Map([
        [
          1042,
          { ...order(1042), paidAt: new Date("2026-11-18T08:00:00.000Z") },
        ],
      ]),
    )

    const outcomes = await processConversionEventImportBatch(context(), [
      undated(2, { orderNumber: 1042 }),
    ])

    expect(outcomes[0]?.reason).toBe("offline")
    const [{ toValues }] = mocks.storeEventRows.mock.calls[0]?.[0].rows as {
      toValues: (d: null) => { occurredAt: Date }
    }[]
    expect(toValues(null).occurredAt).toEqual(
      new Date("2026-11-18T08:00:00.000Z"),
    )
  })

  test("a derived time older than Meta accepts is expired, like a typed one", async () => {
    mocks.loadOrderFieldsByNumber.mockResolvedValue(
      new Map([
        [
          1042,
          { ...order(1042), paidAt: new Date("2020-01-01T00:00:00.000Z") },
        ],
      ]),
    )

    const outcomes = await processConversionEventImportBatch(context(), [
      undated(2, { orderNumber: 1042 }),
    ])

    expect(outcomes[0]?.reason).toBe("expired")
    expect(mocks.storeEventRows).not.toHaveBeenCalled()
  })

  test("no event time and none derivable from the order is refused, never defaulted to now", async () => {
    const outcomes = await processConversionEventImportBatch(context(), [
      undated(2, { orderNumber: 1042, eventName: "lead" }),
    ])

    expect(outcomes[0]).toMatchObject({ reason: "invalid" })
    expect(mocks.storeEventRows).not.toHaveBeenCalled()
  })

  test("a free-text order id alone never takes the ledger", async () => {
    await processConversionEventImportBatch(context(), [
      row(2, { orderId: "SO-1", value: "10", currency: "USD" }),
    ])

    expect(storedValues()).toEqual([null])
  })

  test("the row's own amount wins; the order fills a missing one", async () => {
    await processConversionEventImportBatch(context(), [
      row(2, { orderNumber: 1042, value: "10", currency: "EUR" }),
      row(3, { orderNumber: 7 }),
    ])

    const values = (
      mocks.storeEventRows.mock.calls[0]?.[0].rows as {
        toValues: (d: null) => { value: string; currency: string }
      }[]
    ).map((bulk) => bulk.toValues(null))
    expect(values).toMatchObject([
      { value: "10", currency: "EUR" },
      { value: "49.90", currency: "USD" },
    ])
  })

  test("an order already sent (ledger holder) is a duplicate with the holder named", async () => {
    mocks.storeEventRows.mockImplementation(async ({ rows }) =>
      rows.map(() => ({
        status: "alreadySent",
        alreadySent: { by: "auto", eventId: "ac_1" },
      })),
    )

    const outcomes = await processConversionEventImportBatch(context(), [
      row(2, { orderNumber: 1042 }),
    ])

    expect(outcomes[0]).toMatchObject({
      reason: "duplicate",
      error: { code: "orderEventAlreadySent" },
    })
  })

  test("the same order and event twice in a file: the second row is refused before the store", async () => {
    const ctx = context()
    const outcomes = await processConversionEventImportBatch(ctx, [
      row(2, { orderNumber: 1042 }),
      row(3, { orderNumber: 1042 }),
    ])

    expect(outcomes.map((outcome) => outcome.reason)).toEqual([
      "offline",
      "duplicate",
    ])
    expect(storedValues()).toEqual(["order-id-1042"])
  })

  test("a dry run reaches the same outcomes without storing", async () => {
    const rows = [
      row(2, { orderNumber: 1042 }),
      row(3, { orderNumber: 1042 }),
      row(4, { orderNumber: 999 }),
    ]
    const real = await processConversionEventImportBatch(context(), rows)
    mocks.storeEventRows.mockClear()
    const dry = await processConversionEventImportBatch(
      context({ dryRun: true }),
      rows,
    )

    expect(dry.map((o) => o.reason)).toEqual(real.map((o) => o.reason))
    expect(mocks.storeEventRows).not.toHaveBeenCalled()
  })

  test("perSource never refuses a repeat inside the file", async () => {
    const outcomes = await processConversionEventImportBatch(
      { ...context(), orderEventDedup: "perSource" },
      [row(2, { orderNumber: 1042 }), row(3, { orderNumber: 1042 })],
    )

    expect(outcomes.map((outcome) => outcome.reason)).toEqual([
      "offline",
      "offline",
    ])
  })
})
